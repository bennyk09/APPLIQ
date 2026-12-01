import { db } from "./firebase-config.js";
import {
  collection,
  doc,
  setDoc,
  getDocs,
  deleteDoc,
  query,
  where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const STORAGE_KEY = "appliq_fields_v1";
const CAMERA_KEY = "appliq_map_camera_v1";

// Default camera (Andhra Pradesh / Telangana agricultural belt, India)
const DEFAULT_CAMERA = { lat: 16.5062, lng: 80.6480, zoom: 15 };

let map = null;
let streetLayer = null;
let satelliteLayer = null;
let currentBasemap = "street";

// Boundary & Editing State
let vertices = []; // [{ lat, lng }]
let rawObservations = []; // Immutable GNSS log
let undoStack = [];
let redoStack = [];
let acceptedSamples = 0;
let rejectedSamples = 0;
let editingFieldId = null;

// Map Layers
let polygonLayer = null;
let vertexMarkers = [];
let gpsMarker = null;
let gpsAccuracyCircle = null;

// GNSS Tracking State
let watchId = null;
let simTimer = null;
let lastValidFix = null;

// UI References
const gnssBadge = document.getElementById("gnss-quality-badge");
const gnssDetail = document.getElementById("gnss-detail-text");
const movementBadge = document.getElementById("movement-status-badge");
const areaHaEl = document.getElementById("metric-area-ha");
const areaAcresEl = document.getElementById("metric-area-acres");
const perimeterEl = document.getElementById("metric-perimeter-m");
const vertexCountEl = document.getElementById("metric-vertex-count");
const sampleStatsEl = document.getElementById("metric-sample-stats");
const validationBox = document.getElementById("geometry-validation-box");
const savedFieldsList = document.getElementById("saved-fields-list");
const syncStatusPill = document.getElementById("offline-sync-pill");

// --- 1. WGS84 Geodesic Math (No planar degree distortion) ---
const EARTH_RADIUS_M = 6378137;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function haversineMeters(p1, p2) {
  const dLat = toRad(p2.lat - p1.lat);
  const dLng = toRad(p2.lng - p1.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(p1.lat)) * Math.cos(toRad(p2.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function calculateGeodesicAreaSqM(pts) {
  if (pts.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    const lon1 = toRad(p1.lng);
    const lon2 = toRad(p2.lng);
    const lat1 = toRad(p1.lat);
    const lat2 = toRad(p2.lat);
    total += (lon2 - lon1) * (2 + Math.sin(lat1) + Math.sin(lat2));
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

function calculatePerimeterM(pts) {
  if (pts.length < 2) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const next = pts[(i + 1) % pts.length];
    if (pts.length === 2 && i === 1) break;
    sum += haversineMeters(pts[i], next);
  }
  return sum;
}

// --- 2. Geometry Validation (Self-Intersection & Plausibility) ---
function segmentsIntersect(a, b, c, d) {
  function ccw(p1, p2, p3) {
    return (p3.lat - p1.lat) * (p2.lng - p1.lng) > (p2.lat - p1.lat) * (p3.lng - p1.lng);
  }
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}

function validatePolygon(pts) {
  if (pts.length < 3) {
    return { valid: false, message: "Add at least 3 distinct vertices to form a closed field boundary." };
  }

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) {
      return { valid: false, message: `Invalid coordinates at vertex ${i + 1}.` };
    }
    const next = pts[(i + 1) % pts.length];
    if (haversineMeters(p, next) < 0.2) {
      return { valid: false, message: `Duplicate or zero-length edge near vertex ${i + 1}.` };
    }
  }

  // Check non-adjacent edge intersections
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // Adjacent closing edge
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (segmentsIntersect(a1, a2, b1, b2)) {
        return {
          valid: false,
          message: `Self-intersecting boundary detected between edge ${i + 1} and edge ${j + 1}. Drag or undo vertices to fix.`
        };
      }
    }
  }

  const areaSqM = calculateGeodesicAreaSqM(pts);
  if (areaSqM <= 1) {
    return { valid: false, message: "Polygon area must be greater than 1 sq. metre." };
  }

  return { valid: true, message: "Valid closed WGS84 polygon ready to save." };
}

// --- 3. Map Initialization (Map-First Immediate Startup) ---
function initMap() {
  let savedCam = DEFAULT_CAMERA;
  try {
    const rawCam = localStorage.getItem(CAMERA_KEY);
    if (rawCam) savedCam = JSON.parse(rawCam);
  } catch (_) {}

  map = L.map("appliq-map", {
    center: [savedCam.lat, savedCam.lng],
    zoom: savedCam.zoom,
    zoomControl: true
  });

  streetLayer = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 20,
    attribution: '&copy; OpenStreetMap contributors'
  });

  satelliteLayer = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 19,
      attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics"
    }
  );

  streetLayer.addTo(map);

  map.on("moveend", () => {
    const c = map.getCenter();
    localStorage.setItem(CAMERA_KEY, JSON.stringify({ lat: c.lat, lng: c.lng, zoom: map.getZoom() }));
  });

  // Tap map to add boundary vertex when in Tap mode
  map.on("click", (e) => {
    const mode = document.getElementById("capture-mode-select").value;
    if (mode !== "tap") return;
    pushUndoState();
    vertices.push({ lat: Number(e.latlng.lat.toFixed(7)), lng: Number(e.latlng.lng.toFixed(7)) });
    rawObservations.push({
      lat: e.latlng.lat,
      lng: e.latlng.lng,
      accuracy_m: null,
      timestamp_utc: new Date().toISOString(),
      source: "manual_map_tap"
    });
    renderBoundary();
  });

  renderSavedFieldsList();
  renderBoundary();
}

// --- 4. Render Polygon, Draggable Vertices & Metrics ---
function pushUndoState() {
  undoStack.push(JSON.stringify(vertices));
  if (undoStack.length > 40) undoStack.shift();
  redoStack = [];
}

function renderBoundary() {
  if (polygonLayer) {
    map.removeLayer(polygonLayer);
    polygonLayer = null;
  }
  vertexMarkers.forEach((m) => map.removeLayer(m));
  vertexMarkers = [];

  const validation = validatePolygon(vertices);

  if (vertices.length >= 2) {
    const latLngs = vertices.map((v) => [v.lat, v.lng]);
    if (vertices.length >= 3) {
      polygonLayer = L.polygon(latLngs, {
        color: validation.valid ? "#155e37" : "#b42318",
        fillColor: validation.valid ? "#84cc16" : "#f87171",
        fillOpacity: 0.28,
        weight: 3
      }).addTo(map);
    } else {
      polygonLayer = L.polyline(latLngs, {
        color: "#155e37",
        weight: 3,
        dashArray: "6, 6"
      }).addTo(map);
    }
  }

  // Draggable vertex handles
  vertices.forEach((v, idx) => {
    const icon = L.divIcon({
      className: "vertex-pin",
      html: `<span>${idx + 1}</span>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11]
    });

    const marker = L.marker([v.lat, v.lng], { draggable: true, icon }).addTo(map);
    marker.on("dragstart", () => pushUndoState());
    marker.on("dragend", (ev) => {
      const pos = ev.target.getLatLng();
      vertices[idx] = { lat: Number(pos.lat.toFixed(7)), lng: Number(pos.lng.toFixed(7)) };
      renderBoundary();
    });
    vertexMarkers.push(marker);
  });

  // Update Readouts
  const areaSqM = calculateGeodesicAreaSqM(vertices);
  const areaHa = areaSqM / 10000;
  const areaAcres = areaSqM * 0.000247105381;
  const perimM = calculatePerimeterM(vertices);

  areaHaEl.textContent = `${areaHa.toFixed(4)} ha`;
  areaAcresEl.textContent = `${areaAcres.toFixed(3)} acres`;
  perimeterEl.textContent = `${perimM.toFixed(1)} m`;
  vertexCountEl.textContent = String(vertices.length);
  sampleStatsEl.textContent = `${acceptedSamples} accepted / ${rejectedSamples} rejected`;

  validationBox.textContent = validation.message;
  validationBox.className = `validation-banner ${validation.valid ? "valid" : "invalid"}`;
}

// --- 5. GNSS Quality Gate & 2-Metre Movement Heuristic ---
function classifyGnssFix(accuracyM, ageMs) {
  if (!Number.isFinite(accuracyM) || ageMs > 10000) {
    return { state: "poor", label: "Poor / Stale Fix", accept: false, css: "poor" };
  }
  if (accuracyM <= 5) {
    return { state: "good", label: `Good Fix (±${accuracyM.toFixed(1)} m)`, accept: true, css: "good" };
  }
  if (accuracyM <= 15) {
    return { state: "weak", label: `Weak Fix (±${accuracyM.toFixed(1)} m)`, accept: true, css: "weak" };
  }
  return { state: "poor", label: `Poor Fix (±${accuracyM.toFixed(1)} m)`, accept: false, css: "poor" };
}

function handleIncomingPosition(posData, sourceType = "phone_gnss") {
  const { lat, lng, accuracy_m, altitude = null, speed = null, heading = null, timestamp } = posData;
  const now = Date.now();
  const fixTime = timestamp || now;
  const ageMs = Math.max(0, now - fixTime);

  const rawObs = {
    lat,
    lng,
    accuracy_m,
    altitude_m: altitude,
    speed_mps: speed,
    bearing_deg: heading,
    device_timestamp_utc: new Date(fixTime).toISOString(),
    receive_timestamp_utc: new Date(now).toISOString(),
    source: sourceType
  };
  rawObservations.push(rawObs);

  const quality = classifyGnssFix(accuracy_m, ageMs);
  gnssBadge.textContent = quality.label;
  gnssBadge.className = `gnss-pill ${quality.css}`;
  gnssDetail.textContent = `${lat.toFixed(6)}, ${lng.toFixed(6)} · ${sourceType}`;

  // Draw current location & uncertainty circle
  if (gpsMarker) map.removeLayer(gpsMarker);
  if (gpsAccuracyCircle) map.removeLayer(gpsAccuracyCircle);

  gpsAccuracyCircle = L.circle([lat, lng], {
    radius: Math.max(accuracy_m || 5, 1),
    color: quality.css === "good" ? "#16a34a" : quality.css === "weak" ? "#d97706" : "#dc2626",
    fillOpacity: 0.14,
    weight: 1.5
  }).addTo(map);

  gpsMarker = L.circleMarker([lat, lng], {
    radius: 7,
    color: "#ffffff",
    weight: 2,
    fillColor: "#14331f",
    fillOpacity: 1
  }).addTo(map);

  // Uncertainty-aware 2m movement check
  if (lastValidFix) {
    const dispM = haversineMeters(lastValidFix, { lat, lng });
    const combinedUncertainty = Math.sqrt((lastValidFix.accuracy_m || 5) ** 2 + (accuracy_m || 5) ** 2);
    if (dispM > Math.max(2.0, combinedUncertainty)) {
      movementBadge.textContent = `Movement: Confirmed (${dispM.toFixed(1)} m)`;
    } else if (dispM >= 1.5) {
      movementBadge.textContent = `Movement: Ambiguous (${dispM.toFixed(1)} m vs ±${combinedUncertainty.toFixed(1)} m)`;
    } else {
      movementBadge.textContent = `Movement: Not detected (${dispM.toFixed(1)} m)`;
    }
  }

  const mode = document.getElementById("capture-mode-select").value;
  if (mode === "gps" || mode === "sim") {
    if (!quality.accept) {
      rejectedSamples++;
      renderBoundary();
      return;
    }

    // Distance thinning (preserve corners, skip duplicate stationary samples < 2m)
    if (vertices.length > 0) {
      const distFromLastVertex = haversineMeters(vertices[vertices.length - 1], { lat, lng });
      if (distFromLastVertex < 2.0) {
        renderBoundary();
        return;
      }
    }

    pushUndoState();
    vertices.push({ lat: Number(lat.toFixed(7)), lng: Number(lng.toFixed(7)) });
    acceptedSamples++;
    lastValidFix = { lat, lng, accuracy_m };
    map.panTo([lat, lng]);
    renderBoundary();
  } else {
    lastValidFix = { lat, lng, accuracy_m };
  }
}

function stopAllTracking() {
  if (watchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  if (simTimer !== null) {
    clearInterval(simTimer);
    simTimer = null;
  }
}

function startPhoneGps() {
  stopAllTracking();
  if (!navigator.geolocation) {
    window.APPLIQ_TOAST?.("Geolocation is not supported in this browser.");
    return;
  }
  gnssBadge.textContent = "Acquiring GPS fix...";
  gnssBadge.className = "gnss-pill weak";

  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      handleIncomingPosition(
        {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy_m: pos.coords.accuracy,
          altitude: pos.coords.altitude,
          speed: pos.coords.speed,
          heading: pos.coords.heading,
          timestamp: pos.timestamp
        },
        "phone_gnss"
      );
    },
    (err) => {
      gnssBadge.textContent = "No Fix";
      gnssBadge.className = "gnss-pill poor";
      gnssDetail.textContent = err.message;
    },
    { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
  );
}

// Simulated perimeter walk around current map center (for desktop testing)
function startSimulatedWalk() {
  stopAllTracking();
  const c = map.getCenter();
  const dLat = 0.00045; // ~50m
  const dLng = 0.00055;
  const route = [
    { lat: c.lat, lng: c.lng, acc: 3.2 },
    { lat: c.lat + dLat * 0.5, lng: c.lng, acc: 3.8 },
    { lat: c.lat + dLat, lng: c.lng, acc: 4.1 },
    { lat: c.lat + dLat, lng: c.lng + dLng * 0.5, acc: 18.5 }, // Simulated poor outlier (should be rejected!)
    { lat: c.lat + dLat, lng: c.lng + dLng, acc: 3.5 },
    { lat: c.lat, lng: c.lng + dLng, acc: 4.4 }
  ];

  let step = 0;
  window.APPLIQ_TOAST?.("Simulating field walk (includes 1 poor-accuracy outlier to test filtering)...");
  simTimer = setInterval(() => {
    if (step >= route.length) {
      stopAllTracking();
      window.APPLIQ_TOAST?.("Simulated perimeter walk complete.");
      return;
    }
    const pt = route[step++];
    handleIncomingPosition(
      { lat: pt.lat, lng: pt.lng, accuracy_m: pt.acc, timestamp: Date.now() },
      "simulated_gnss"
    );
  }, 900);
}

// --- 6. Offline-First Storage & Cloud Firestore Sync ---
function getLocalFields() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
  } catch {
    return [];
  }
}

function setLocalFields(list) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  updateSyncPill();
}

function updateSyncPill() {
  const fields = getLocalFields();
  const pending = fields.filter((f) => f.syncState !== "synced").length;
  if (!navigator.onLine) {
    syncStatusPill.textContent = `Offline (${pending} pending)`;
    syncStatusPill.className = "sync-status offline";
  } else if (pending > 0) {
    syncStatusPill.textContent = `${pending} Local Pending`;
    syncStatusPill.className = "sync-status pending";
  } else {
    syncStatusPill.textContent = "All Fields Synced";
    syncStatusPill.className = "sync-status synced";
  }
}

function generateUuid() {
  return crypto.randomUUID ? crypto.randomUUID() : `fld-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function saveCurrentField() {
  const validation = validatePolygon(vertices);
  if (!validation.valid) {
    window.APPLIQ_TOAST?.(validation.message);
    return;
  }

  const farmName = document.getElementById("input-farm-name").value.trim() || "My Farm";
  const fieldName = document.getElementById("input-field-name").value.trim();
  const cropName = document.getElementById("input-crop-name").value.trim();

  if (!fieldName) {
    window.APPLIQ_TOAST?.("Please enter a Field Name before saving.");
    return;
  }

  const areaSqM = calculateGeodesicAreaSqM(vertices);
  const perimM = calculatePerimeterM(vertices);
  const nowIso = new Date().toISOString();

  const allFields = getLocalFields();
  let record;

  if (editingFieldId) {
    const idx = allFields.findIndex((f) => f.id === editingFieldId);
    const prev = idx >= 0 ? allFields[idx] : null;
    const nextVersion = prev ? (prev.version || 1) + 1 : 1;
    const prevHistory = prev?.history || [];
    if (prev) {
      prevHistory.push({
        version: prev.version || 1,
        areaHa: prev.areaHa,
        vertices: prev.vertices,
        savedAt: prev.updatedAt
      });
    }

    record = {
      id: editingFieldId,
      farmName,
      fieldName,
      cropName,
      areaHa: Number((areaSqM / 10000).toFixed(4)),
      areaAcres: Number((areaSqM * 0.000247105381).toFixed(3)),
      perimeterM: Number(perimM.toFixed(1)),
      version: nextVersion,
      vertices: [...vertices],
      rawObservations: [...rawObservations],
      history: prevHistory,
      syncState: "local_pending",
      updatedAt: nowIso
    };

    if (idx >= 0) allFields[idx] = record;
    else allFields.unshift(record);
  } else {
    record = {
      id: generateUuid(),
      farmName,
      fieldName,
      cropName,
      areaHa: Number((areaSqM / 10000).toFixed(4)),
      areaAcres: Number((areaSqM * 0.000247105381).toFixed(3)),
      perimeterM: Number(perimM.toFixed(1)),
      version: 1,
      vertices: [...vertices],
      rawObservations: [...rawObservations],
      history: [],
      syncState: "local_pending",
      updatedAt: nowIso
    };
    allFields.unshift(record);
  }

  setLocalFields(allFields);
  editingFieldId = null;
  document.getElementById("btn-save-field").textContent = "Save Field Boundary";
  renderSavedFieldsList();
  window.APPLIQ_TOAST?.(`Saved "${fieldName}" (v${record.version}) locally.`);

  await syncAllPendingFields();
}

async function syncAllPendingFields() {
  updateSyncPill();
  const session = window.APPLIQ_SESSION;
  if (!session || !session.user || !navigator.onLine) return;

  const uid = session.user.uid;
  const fields = getLocalFields();
  let changed = false;

  for (const field of fields) {
    if (field.syncState !== "synced") {
      try {
        await setDoc(doc(db, "fields", field.id), {
          ...field,
          ownerId: uid,
          syncState: "synced"
        });
        field.syncState = "synced";
        changed = true;
      } catch (err) {
        field.syncState = "sync_failed";
        changed = true;
        console.error("Field sync error:", err);
      }
    }
  }

  if (changed) {
    setLocalFields(fields);
    renderSavedFieldsList();
  }
}

async function pullCloudFieldsForUser(uid) {
  if (!navigator.onLine) return;
  try {
    const q = query(collection(db, "fields"), where("ownerId", "==", uid));
    const snap = await getDocs(q);
    if (snap.empty) return;

    const local = getLocalFields();
    const byId = new Map(local.map((f) => [f.id, f]));

    snap.forEach((docSnap) => {
      const remote = docSnap.data();
      const existing = byId.get(remote.id);
      // Keep newer version or un-synced local edits without silent overwrite
      if (!existing || (existing.syncState === "synced" && (remote.version || 1) >= (existing.version || 1))) {
        byId.set(remote.id, { ...remote, syncState: "synced" });
      }
    });

    setLocalFields(Array.from(byId.values()));
    renderSavedFieldsList();
  } catch (err) {
    console.warn("Could not fetch cloud fields:", err.message);
  }
}

function renderSavedFieldsList() {
  const fields = getLocalFields();
  updateSyncPill();
  savedFieldsList.innerHTML = "";

  if (fields.length === 0) {
    savedFieldsList.innerHTML = `<p class="empty-note">No saved fields yet. Tap on the map or record a GPS perimeter above.</p>`;
    return;
  }

  fields.forEach((f) => {
    const item = document.createElement("div");
    item.className = "saved-field-row";
    const syncClass = f.syncState === "synced" ? "synced" : f.syncState === "sync_failed" ? "failed" : "pending";
    const syncText = f.syncState === "synced" ? "Synced" : f.syncState === "sync_failed" ? "Sync Failed" : "Local Pending";

    item.innerHTML = `
      <div>
        <div class="field-row-title">
          <strong>${f.fieldName}</strong>
          <span class="ver-pill">v${f.version || 1}</span>
          <span class="sync-mini ${syncClass}">${syncText}</span>
        </div>
        <div class="field-row-meta">
          Farm: ${f.farmName || "-"} ${f.cropName ? `· Crop: ${f.cropName}` : ""} ·
          <strong>${f.areaHa} ha (${f.areaAcres} ac)</strong> · Perimeter: ${f.perimeterM} m
        </div>
      </div>
      <div class="field-row-actions">
        <button type="button" class="mini-btn load-btn" data-id="${f.id}">Edit / View</button>
        <button type="button" class="mini-btn del-btn" data-id="${f.id}">Delete</button>
      </div>
    `;
    savedFieldsList.appendChild(item);
  });

  savedFieldsList.querySelectorAll(".load-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = getLocalFields().find((x) => x.id === btn.dataset.id);
      if (!target) return;
      editingFieldId = target.id;
      vertices = target.vertices.map((v) => ({ ...v }));
      rawObservations = [...(target.rawObservations || [])];
      undoStack = [];
      redoStack = [];
      document.getElementById("input-farm-name").value = target.farmName || "";
      document.getElementById("input-field-name").value = target.fieldName || "";
      document.getElementById("input-crop-name").value = target.cropName || "";
      document.getElementById("btn-save-field").textContent = `Save New Version (v${(target.version || 1) + 1})`;
      renderBoundary();
      if (polygonLayer) {
        map.fitBounds(polygonLayer.getBounds(), { padding: [40, 40] });
      }
      window.APPLIQ_TOAST?.(`Loaded "${target.fieldName}" for editing.`);
    });
  });

  savedFieldsList.querySelectorAll(".del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const remaining = getLocalFields().filter((x) => x.id !== id);
      setLocalFields(remaining);
      renderSavedFieldsList();
      if (window.APPLIQ_SESSION?.user && navigator.onLine) {
        try {
          await deleteDoc(doc(db, "fields", id));
        } catch (_) {}
      }
      window.APPLIQ_TOAST?.("Field removed.");
    });
  });
}

// --- 7. Wire Controls & Auth Listeners ---
document.addEventListener("DOMContentLoaded", () => {
  initMap();

  document.getElementById("btn-basemap-street").addEventListener("click", (e) => {
    if (currentBasemap === "street") return;
    map.removeLayer(satelliteLayer);
    streetLayer.addTo(map);
    currentBasemap = "street";
    e.target.classList.add("active");
    document.getElementById("btn-basemap-sat").classList.remove("active");
  });

  document.getElementById("btn-basemap-sat").addEventListener("click", (e) => {
    if (currentBasemap === "sat") return;
    map.removeLayer(streetLayer);
    satelliteLayer.addTo(map);
    currentBasemap = "sat";
    e.target.classList.add("active");
    document.getElementById("btn-basemap-street").classList.remove("active");
  });

  document.getElementById("btn-locate-me").addEventListener("click", () => {
    if (!navigator.geolocation) {
      window.APPLIQ_TOAST?.("Geolocation unavailable.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        map.setView([pos.coords.latitude, pos.coords.longitude], 17);
        handleIncomingPosition(
          {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy_m: pos.coords.accuracy,
            timestamp: pos.timestamp
          },
          "phone_gnss_single"
        );
      },
      (err) => window.APPLIQ_TOAST?.("GPS error: " + err.message),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  document.getElementById("capture-mode-select").addEventListener("change", (e) => {
    const mode = e.target.value;
    if (mode === "gps") startPhoneGps();
    else if (mode === "sim") startSimulatedWalk();
    else stopAllTracking();
  });

  document.getElementById("btn-undo-vertex").addEventListener("click", () => {
    if (undoStack.length === 0) return;
    redoStack.push(JSON.stringify(vertices));
    vertices = JSON.parse(undoStack.pop());
    renderBoundary();
  });

  document.getElementById("btn-redo-vertex").addEventListener("click", () => {
    if (redoStack.length === 0) return;
    undoStack.push(JSON.stringify(vertices));
    vertices = JSON.parse(redoStack.pop());
    renderBoundary();
  });

  document.getElementById("btn-clear-boundary").addEventListener("click", () => {
    stopAllTracking();
    document.getElementById("capture-mode-select").value = "tap";
    pushUndoState();
    vertices = [];
    rawObservations = [];
    acceptedSamples = 0;
    rejectedSamples = 0;
    editingFieldId = null;
    document.getElementById("btn-save-field").textContent = "Save Field Boundary";
    renderBoundary();
  });

  document.getElementById("btn-save-field").addEventListener("click", saveCurrentField);
  document.getElementById("btn-sync-now").addEventListener("click", async () => {
    if (!window.APPLIQ_SESSION) {
      window.APPLIQ_OPEN_AUTH?.("login");
      return;
    }
    await syncAllPendingFields();
    window.APPLIQ_TOAST?.("Cloud synchronization complete.");
  });

  window.addEventListener("online", () => {
    syncAllPendingFields();
  });
  window.addEventListener("offline", updateSyncPill);
});

window.addEventListener("appliq:auth-changed", async (e) => {
  const session = e.detail;
  if (session?.user) {
    await syncAllPendingFields();
    await pullCloudFieldsForUser(session.user.uid);
  }
});