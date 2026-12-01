const EARTH_RADIUS_M = 6378137;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceM(coordA, coordB) {
  const [lon1, lat1] = coordA;
  const [lon2, lat2] = coordB;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function segmentsIntersect(p1, p2, q1, q2) {
  const ccw = (a, b, c) =>
    (c[1] - a[1]) * (b[0] - a[0]) > (b[1] - a[1]) * (c[0] - a[0]);
  return (
    ccw(p1, q1, q2) !== ccw(p2, q1, q2) && ccw(p1, p2, q1) !== ccw(p1, p2, q2)
  );
}

function createCirclePolygon(centerLngLat, radiusMeters, steps = 48) {
  const [lng, lat] = centerLngLat;
  const latRad = toRad(lat);
  const coords = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * 2 * Math.PI;
    const dx = radiusMeters * Math.cos(angle);
    const dy = radiusMeters * Math.sin(angle);
    const dLat = (dy / EARTH_RADIUS_M) * (180 / Math.PI);
    const dLng =
      (dx / (EARTH_RADIUS_M * Math.cos(latRad))) * (180 / Math.PI);
    coords.push([lng + dLng, lat + dLat]);
  }
  return {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [coords] },
    properties: {}
  };
}

export class FieldMapEngine {
  constructor({
    containerId,
    fallbackCanvasId,
    onLocationUpdate,
    onPolygonChange
  }) {
    this.containerId = containerId;
    this.fallbackCanvas = document.getElementById(fallbackCanvasId);
    this.onLocationUpdate = onLocationUpdate;
    this.onPolygonChange = onPolygonChange;

    this.map = null;
    this.watchId = null;
    this.isRecordingWalk = false;
    this.tapDrawEnabled = false;
    this.rawObservations = [];
    this.draftVertices = [];
    this.acceptedSamples = 0;
    this.rejectedSamples = 0;
    this.lastAcceptedFix = null;
    this.savedFields = [];
    this.editingFieldId = null;
  }

  init(initialFields = []) {
    this.savedFields = initialFields;
    const cachedCenter = JSON.parse(
      localStorage.getItem("aaplio_last_camera") || "[78.4867, 17.3850]"
    );

    const styleSpec = {
      version: 8,
      sources: {
        street: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution: "© OpenStreetMap contributors"
        },
        terrain: {
          type: "raster",
          tiles: ["https://tile.opentopomap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution: "© OpenTopoMap (CC-BY-SA)"
        },
        satellite: {
          type: "raster",
          tiles: [
            "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
          ],
          tileSize: 256,
          attribution: "Tiles © Esri"
        }
      },
      layers: [
        { id: "layer-street", type: "raster", source: "street" },
        {
          id: "layer-terrain",
          type: "raster",
          source: "terrain",
          layout: { visibility: "none" }
        },
        {
          id: "layer-satellite",
          type: "raster",
          source: "satellite",
          layout: { visibility: "none" }
        }
      ]
    };

    try {
      this.map = new maplibregl.Map({
        container: this.containerId,
        style: styleSpec,
        center: cachedCenter,
        zoom: 15
      });

      this.map.addControl(new maplibregl.NavigationControl(), "top-right");

      this.map.on("load", () => {
        this._setupVectorLayers();
        this.renderSavedFields(this.savedFields);
        this.startLocationWatch(false);
      });

      this.map.on("moveend", () => {
        const c = this.map.getCenter();
        localStorage.setItem(
          "aaplio_last_camera",
          JSON.stringify([Number(c.lng.toFixed(6)), Number(c.lat.toFixed(6))])
        );
      });

      this.map.on("error", () => {
        if (!navigator.onLine) {
          this._renderOfflineOutline();
        }
      });

      this.map.on("click", (e) => {
        if (!this.tapDrawEnabled) return;
        this.addManualVertex([e.lngLat.lng, e.lngLat.lat]);
      });
    } catch (err) {
      this._renderOfflineOutline();
    }
  }

  _setupVectorLayers() {
    const emptyFC = { type: "FeatureCollection", features: [] };

    this.map.addSource("saved-fields", { type: "geojson", data: emptyFC });
    this.map.addSource("draft-polygon", { type: "geojson", data: emptyFC });
    this.map.addSource("draft-vertices", { type: "geojson", data: emptyFC });
    this.map.addSource("gps-accuracy", { type: "geojson", data: emptyFC });
    this.map.addSource("gps-point", { type: "geojson", data: emptyFC });

    this.map.addLayer({
      id: "saved-fields-fill",
      type: "fill",
      source: "saved-fields",
      paint: { "fill-color": "#1b6b3a", "fill-opacity": 0.28 }
    });

    this.map.addLayer({
      id: "saved-fields-outline",
      type: "line",
      source: "saved-fields",
      paint: { "line-color": "#134e2a", "line-width": 2.5 }
    });

    this.map.addLayer({
      id: "draft-polygon-fill",
      type: "fill",
      source: "draft-polygon",
      paint: { "fill-color": "#f59e0b", "fill-opacity": 0.28 }
    });

    this.map.addLayer({
      id: "draft-polygon-line",
      type: "line",
      source: "draft-polygon",
      paint: {
        "line-color": "#d97706",
        "line-width": 3,
        "line-dasharray": [2, 1]
      }
    });

    this.map.addLayer({
      id: "draft-vertices-layer",
      type: "circle",
      source: "draft-vertices",
      paint: {
        "circle-radius": 6,
        "circle-color": "#ffffff",
        "circle-stroke-width": 2.5,
        "circle-stroke-color": "#b45309"
      }
    });

    this.map.addLayer({
      id: "gps-accuracy-fill",
      type: "fill",
      source: "gps-accuracy",
      paint: { "fill-color": "#2563eb", "fill-opacity": 0.14 }
    });

    this.map.addLayer({
      id: "gps-point-circle",
      type: "circle",
      source: "gps-point",
      paint: {
        "circle-radius": 7,
        "circle-color": "#2563eb",
        "circle-stroke-width": 2.5,
        "circle-stroke-color": "#ffffff"
      }
    });
  }

  setBasemap(layerKey) {
    if (!this.map) return;
    ["street", "terrain", "satellite"].forEach((key) => {
      if (this.map.getLayer(`layer-${key}`)) {
        this.map.setLayoutProperty(
          `layer-${key}`,
          "visibility",
          key === layerKey ? "visible" : "none"
        );
      }
    });
  }

  startLocationWatch(highAccuracy = false) {
    if (!("geolocation" in navigator)) {
      this.onLocationUpdate?.({
        state: "No fix",
        badgeClass: "pill-danger",
        summary: "Browser geolocation unavailable. Use manual tap vertex editing."
      });
      return;
    }

    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
    }

    this.watchId = navigator.geolocation.watchPosition(
      (pos) => this._handlePosition(pos),
      (err) => {
        this.onLocationUpdate?.({
          state: "No fix",
          badgeClass: "pill-danger",
          summary: `Location error (${err.message}). Manual map editing remains available.`
        });
      },
      {
        enableHighAccuracy: highAccuracy || this.isRecordingWalk,
        maximumAge: highAccuracy ? 1000 : 5000,
        timeout: 12000
      }
    );
  }

  centerOnCurrentFix() {
    if (this.lastAcceptedFix && this.map) {
      this.map.flyTo({ center: this.lastAcceptedFix.coord, zoom: 18 });
    } else {
      this.startLocationWatch(true);
    }
  }

  _handlePosition(pos) {
    const { latitude, longitude, accuracy, speed, heading } = pos.coords;
    const obs = {
      coord: [longitude, latitude],
      accuracyM: Number(accuracy.toFixed(1)),
      speedMps: speed ?? null,
      bearingDeg: heading ?? null,
      observedAt: new Date(pos.timestamp).toISOString(),
      receivedAt: new Date().toISOString(),
      source: "PhoneLocationProvider"
    };

    this.rawObservations.push(obs);

    const ageSec = (Date.now() - pos.timestamp) / 1000;
    let state = "Poor/stale fix";
    let badgeClass = "pill-danger";

    if (ageSec <= 30 && accuracy <= 5) {
      state = "Good phone fix";
      badgeClass = "pill-ok";
    } else if (ageSec <= 30 && accuracy <= 15) {
      state = "Weak phone fix";
      badgeClass = "pill-warn";
    }

    if (this.map && this.map.getSource("gps-point")) {
      this.map.getSource("gps-point").setData({
        type: "Feature",
        geometry: { type: "Point", coordinates: obs.coord }
      });
      this.map
        .getSource("gps-accuracy")
        .setData(createCirclePolygon(obs.coord, Math.min(accuracy, 150)));
    }

    let movementStatus = "idle";
    if (this.isRecordingWalk) {
      if (state === "Poor/stale fix") {
        this.rejectedSamples += 1;
        movementStatus = "rejected_poor_accuracy";
      } else if (!this.lastAcceptedFix) {
        this.lastAcceptedFix = obs;
        this.acceptedSamples += 1;
        this.draftVertices.push(obs.coord);
        movementStatus = "confirmed_start";
        this._refreshDraftLayers();
      } else {
        const displacement = haversineDistanceM(
          this.lastAcceptedFix.coord,
          obs.coord
        );
        const combinedUncertainty =
          this.lastAcceptedFix.accuracyM + obs.accuracyM;

        if (displacement > Math.max(2.0, combinedUncertainty * 0.6)) {
          this.lastAcceptedFix = obs;
          this.acceptedSamples += 1;
          this.draftVertices.push(obs.coord);
          movementStatus = "confirmed";
          this._refreshDraftLayers();
        } else {
          movementStatus = "ambiguous_within_uncertainty";
        }
      }
    } else if (state !== "Poor/stale fix") {
      this.lastAcceptedFix = obs;
    }

    this.onLocationUpdate?.({
      state,
      badgeClass,
      obs,
      movementStatus,
      acceptedSamples: this.acceptedSamples,
      rejectedSamples: this.rejectedSamples,
      summary: `${state} (±${obs.accuracyM} m) • ${latitude.toFixed(6)}, ${longitude.toFixed(6)} • Movement: ${movementStatus} • Accepted/Rejected: ${this.acceptedSamples}/${this.rejectedSamples}`
    });
  }

  toggleWalkRecording() {
    this.isRecordingWalk = !this.isRecordingWalk;
    this.startLocationWatch(this.isRecordingWalk);
    return this.isRecordingWalk;
  }

  toggleTapDrawMode() {
    this.tapDrawEnabled = !this.tapDrawEnabled;
    if (this.map) {
      this.map.getCanvas().style.cursor = this.tapDrawEnabled ? "crosshair" : "";
    }
    return this.tapDrawEnabled;
  }

  addManualVertex(coord) {
    this.draftVertices.push([
      Number(coord[0].toFixed(7)),
      Number(coord[1].toFixed(7))
    ]);
    this._refreshDraftLayers();
  }

  undoVertex() {
    this.draftVertices.pop();
    this._refreshDraftLayers();
  }

  clearDraft() {
    this.draftVertices = [];
    this.editingFieldId = null;
    this.acceptedSamples = 0;
    this.rejectedSamples = 0;
    this._refreshDraftLayers();
  }

  loadFieldForEditing(field) {
    this.editingFieldId = field.id;
    const ring = field.coordinates || [];
    // Strip closing duplicate vertex if present
    if (
      ring.length > 1 &&
      ring[0][0] === ring[ring.length - 1][0] &&
      ring[0][1] === ring[ring.length - 1][1]
    ) {
      this.draftVertices = ring.slice(0, -1);
    } else {
      this.draftVertices = [...ring];
    }
    this._refreshDraftLayers();
    if (this.map && this.draftVertices.length > 0) {
      this.map.flyTo({ center: this.draftVertices[0], zoom: 17 });
    }
  }

  renderSavedFields(fields) {
    this.savedFields = fields;
    if (!navigator.onLine) {
      this._renderOfflineOutline();
    }
    if (!this.map || !this.map.getSource("saved-fields")) return;

    const features = fields
      .filter((f) => Array.isArray(f.coordinates) && f.coordinates.length >= 4)
      .map((f) => ({
        type: "Feature",
        properties: { id: f.id, name: f.name, areaHectares: f.areaHectares },
        geometry: { type: "Polygon", coordinates: [f.coordinates] }
      }));

    this.map.getSource("saved-fields").setData({
      type: "FeatureCollection",
      features
    });
  }

  _refreshDraftLayers() {
    const metrics = this.validateAndMeasurePolygon(this.draftVertices);
    this.onPolygonChange?.(metrics);

    if (!this.map || !this.map.getSource("draft-vertices")) return;

    const pointFeatures = this.draftVertices.map((coord, idx) => ({
      type: "Feature",
      properties: { index: idx },
      geometry: { type: "Point", coordinates: coord }
    }));

    this.map.getSource("draft-vertices").setData({
      type: "FeatureCollection",
      features: pointFeatures
    });

    if (this.draftVertices.length >= 3) {
      this.map.getSource("draft-polygon").setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Polygon", coordinates: [metrics.closedRing] }
          }
        ]
      });
    } else if (this.draftVertices.length === 2) {
      this.map.getSource("draft-polygon").setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "LineString", coordinates: this.draftVertices }
          }
        ]
      });
    } else {
      this.map.getSource("draft-polygon").setData({
        type: "FeatureCollection",
        features: []
      });
    }
  }

  validateAndMeasurePolygon(vertices) {
    const errors = [];
    if (!Array.isArray(vertices) || vertices.length < 3) {
      errors.push("At least 3 distinct vertices are required.");
      return {
        valid: false,
        errors,
        vertexCount: vertices?.length || 0,
        areaSqM: 0,
        areaHectares: 0,
        areaAcres: 0,
        perimeterM: 0,
        closedRing: []
      };
    }

    for (const [lng, lat] of vertices) {
      if (
        typeof lng !== "number" ||
        typeof lat !== "number" ||
        lng < -180 ||
        lng > 180 ||
        lat < -90 ||
        lat > 90
      ) {
        errors.push("Invalid WGS84 coordinates detected.");
        break;
      }
    }

    const closedRing = [...vertices, vertices[0]];
    const n = closedRing.length - 1;

    // Self-intersection check on non-adjacent edges
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (
          segmentsIntersect(
            closedRing[i],
            closedRing[i + 1],
            closedRing[j],
            closedRing[j + 1]
          )
        ) {
          errors.push("Polygon boundary self-intersects. Undo or adjust vertices.");
          break;
        }
      }
    }

    // Geodesic perimeter (m) & spherical excess area (m^2) on WGS84 ellipsoid
    let perimeterM = 0;
    let sphericalSum = 0;
    for (let i = 0; i < n; i++) {
      const p1 = closedRing[i];
      const p2 = closedRing[i + 1];
      perimeterM += haversineDistanceM(p1, p2);
      sphericalSum +=
        toRad(p2[0] - p1[0]) *
        (2 + Math.sin(toRad(p1[1])) + Math.sin(toRad(p2[1])));
    }

    const areaSqM = Math.abs((sphericalSum * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
    const areaHectares = areaSqM / 10000;
    const areaAcres = areaSqM / 4046.8564224;

    if (areaSqM <= 1) {
      errors.push("Calculated field area must be greater than zero.");
    }

    return {
      valid: errors.length === 0,
      errors,
      vertexCount: vertices.length,
      areaSqM: Number(areaSqM.toFixed(2)),
      areaHectares: Number(areaHectares.toFixed(4)),
      areaAcres: Number(areaAcres.toFixed(3)),
      perimeterM: Number(perimeterM.toFixed(1)),
      closedRing
    };
  }

  _renderOfflineOutline() {
    if (!this.fallbackCanvas) return;
    this.fallbackCanvas.classList.remove("hidden");
    const ctx = this.fallbackCanvas.getContext("2d");
    const w = (this.fallbackCanvas.width = this.fallbackCanvas.offsetWidth || 800);
    const h = (this.fallbackCanvas.height = this.fallbackCanvas.offsetHeight || 420);

    ctx.fillStyle = "#e8efe9";
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "#cbd8d0";
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    ctx.fillStyle = "#14241b";
    ctx.font = "600 13px system-ui";
    ctx.fillText(
      `Offline Grid View • ${this.savedFields.length} cached field(s) available locally`,
      16,
      26
    );
  }
}