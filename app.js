import { auth, db, firebaseSdk } from "./firebase-config.js";
import { FieldMapEngine } from "./field-map.js";

const STORAGE_KEYS = {
  FARMS: "aaplio_farms_v1",
  FIELDS: "aaplio_fields_v1",
  SYNC_QUEUE: "aaplio_sync_queue_v1",
  HISTORY: "aaplio_history_v1",
  CUSTOM_PRODUCTS: "aaplio_admin_products_v1",
  CUSTOM_USES: "aaplio_admin_uses_v1"
};

// Baseline reviewed regulatory records (augmented dynamically by Firestore & local-admin)
const BASELINE_PRODUCTS = [
  {
    id: "PROD-001",
    name: "Coragen (Chlorantraniliprole 18.5% SC)",
    formulation: "SC",
    activeIngredient: "Chlorantraniliprole 18.5% w/w",
    manufacturer: "FMC India Pvt Ltd",
    registrationNo: "CIR-64321",
    gtin: "8901234567890",
    status: "active",
    verificationState: "catalogue_match",
    sourceDoc: "CIB&RC Approved Label Rev 2025.2",
    reviewedBy: "Dr. K. Rao (Agronomist)",
    verifiedDate: "2026-02-14"
  },
  {
    id: "PROD-002",
    name: "Chess (Pymetrozine 50% WG)",
    formulation: "WG",
    activeIngredient: "Pymetrozine 50% w/w",
    manufacturer: "Syngenta India Ltd",
    registrationNo: "CIR-71890",
    gtin: "8909876543210",
    status: "active",
    verificationState: "catalogue_match",
    sourceDoc: "PPQS Approved Leaflet Rev 2025.4",
    reviewedBy: "S. Devi (Content Reviewer)",
    verifiedDate: "2026-03-10"
  },
  {
    id: "PROD-003",
    name: "Legacy Monocrotophos 36% SL (Restricted)",
    formulation: "SL",
    activeIngredient: "Monocrotophos 36% w/w",
    manufacturer: "Generic Agro Ltd",
    registrationNo: "CIR-10492",
    gtin: "8901112223334",
    status: "restricted_or_suspended",
    verificationState: "restricted_or_suspended",
    sourceDoc: "Govt. of India Gazette Restriction Order",
    reviewedBy: "Regulatory Compliance Team",
    verifiedDate: "2026-01-20"
  }
];

const BASELINE_APPROVED_USES = [
  {
    id: "USE-101",
    productId: "PROD-001",
    formulation: "SC",
    crop: "Cotton",
    target: "Bollworm",
    method: "Foliar Spray",
    doseValue: 150,
    doseUnit: "mL",
    doseBasis: "per_hectare",
    waterVolumePerHa: 500,
    phiDays: 10,
    reiHours: 12,
    ppeText: "Wear chemical-resistant gloves, protective eyewear, mask, and full-sleeve coveralls.",
    restrictions: "Do not spray during peak bee foraging. Maximum 2 applications per crop season.",
    sourceRef: "CIB&RC Label Section 4.1 (p. 2)"
  },
  {
    id: "USE-102",
    productId: "PROD-001",
    formulation: "SC",
    crop: "Maize",
    target: "Fall Armyworm",
    method: "Foliar Spray",
    doseValue: 200,
    doseUnit: "mL",
    doseBasis: "per_hectare",
    waterVolumePerHa: 500,
    phiDays: 14,
    reiHours: 12,
    ppeText: "Gloves, face shield/mask, apron, and boots required.",
    restrictions: "Apply into leaf whorl at early larval instar stage.",
    sourceRef: "CIB&RC Label Extension 2025 (p. 3)"
  },
  {
    id: "USE-103",
    productId: "PROD-002",
    formulation: "WG",
    crop: "Paddy (Rice)",
    target: "Brown Planthopper",
    method: "Foliar Spray",
    doseValue: 300,
    doseUnit: "g",
    doseBasis: "per_hectare",
    waterVolumePerHa: 500,
    phiDays: 14,
    reiHours: 12,
    ppeText: "Dust/mist respirator, nitrile gloves, and protective clothing.",
    restrictions: "Direct spray toward plant base. Avoid contamination of aquaculture ponds.",
    sourceRef: "PPQS Approved Leaflet (p. 1)"
  }
];

const I18N = {
  en: {
    appTitle: "Field GIS & Label Decision Support",
    appSub: "Offline-first mapping • Verified label dosing",
    navMap: "1. Home / Map",
    navFarms: "2. My Farms",
    navScan: "3. Scan Chemical",
    navValidate: "4. Validate & Mix",
    navTelemetry: "5. Spraying & History"
  },
  te: {
    appTitle: "పొలం మ్యాపింగ్ & పురుగుమందుల నిర్ణయ సహాయకం",
    appSub: "ఆఫ్‌లైన్ మ్యాపింగ్ • ధృవీకరించిన లేబుల్ మోతాదు",
    navMap: "1. హోమ్ / మ్యాప్",
    navFarms: "2. నా పొలాలు",
    navScan: "3. మందు స్కాన్",
    navValidate: "4. నిర్ధారణ & మిశ్రమం",
    navTelemetry: "5. పిచికారీ & చరిత్ర"
  }
};

class AaplioApp {
  constructor() {
    this.lang = "en";
    this.currentUser = null;
    this.farms = this._readStorage(STORAGE_KEYS.FARMS, [
      {
        id: "FARM-DEFAULT",
        name: "Default Home Farm",
        village: "Shadnagar",
        district: "Rangareddy",
        state: "Telangana",
        createdAt: new Date().toISOString()
      }
    ]);
    this.fields = this._readStorage(STORAGE_KEYS.FIELDS, []);
    this.syncQueue = this._readStorage(STORAGE_KEYS.SYNC_QUEUE, []);
    this.history = this._readStorage(STORAGE_KEYS.HISTORY, []);
    this.products = [...BASELINE_PRODUCTS];
    this.approvedUses = [...BASELINE_APPROVED_USES];

    this.latestPolygonMetrics = null;
    this.activeApprovedUse = null;
    this.activeValidatedProduct = null;
    this.scannerStream = null;
    this.scannerTimer = null;
    this.simTimer = null;
    this.simSeq = 10400;
    this.simTankL = 16.0;

    this.mapEngine = new FieldMapEngine({
      containerId: "mapContainer",
      fallbackCanvasId: "offlineGridCanvas",
      onLocationUpdate: (info) => this._handleLocationUpdate(info),
      onPolygonChange: (metrics) => this._handlePolygonChange(metrics)
    });
  }

  async init() {
    // 1. Render map immediately from local storage (never block on auth or network)
    this.mapEngine.init(this.fields);
    this._bindNavigation();
    this._bindMapControls();
    this._bindFarmsControls();
    this._bindScannerControls();
    this._bindValidationControls();
    this._bindTelemetryControls();
    this._updateNetworkStatus();
    this._loadCuratedCatalogue();
    this._renderAllLists();

    window.addEventListener("online", () => {
      this._updateNetworkStatus();
      this.processSyncQueue();
    });
    window.addEventListener("offline", () => this._updateNetworkStatus());

    // 2. Background Firebase Auth & Catalogue Refresh
    this._initFirebaseSession();
  }

  async _initFirebaseSession() {
    try {
      firebaseSdk.onAuthStateChanged(auth, async (user) => {
        if (user) {
          this.currentUser = user;
          await this._fetchRemoteCatalogue();
          await this.processSyncQueue();
        } else {
          await firebaseSdk.signInAnonymously(auth);
        }
      });
    } catch (err) {
      console.warn("Running in local-only offline mode:", err.message);
    }
  }

  _loadCuratedCatalogue() {
    const localAdminProducts = this._readStorage(STORAGE_KEYS.CUSTOM_PRODUCTS, []);
    const localAdminUses = this._readStorage(STORAGE_KEYS.CUSTOM_USES, []);
    this.products = [...BASELINE_PRODUCTS, ...localAdminProducts];
    this.approvedUses = [...BASELINE_APPROVED_USES, ...localAdminUses];
    this._populateProductDropdown();
  }

  async _fetchRemoteCatalogue() {
    if (!navigator.onLine) return;
    try {
      const prodSnap = await firebaseSdk.getDocs(
        firebaseSdk.collection(db, "products")
      );
      const useSnap = await firebaseSdk.getDocs(
        firebaseSdk.collection(db, "approved_uses")
      );

      const remoteProducts = prodSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const remoteUses = useSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

      if (remoteProducts.length > 0) {
        const merged = new Map(this.products.map((p) => [p.id, p]));
        remoteProducts.forEach((p) => merged.set(p.id, p));
        this.products = Array.from(merged.values());
      }
      if (remoteUses.length > 0) {
        const mergedUses = new Map(this.approvedUses.map((u) => [u.id, u]));
        remoteUses.forEach((u) => mergedUses.set(u.id, u));
        this.approvedUses = Array.from(mergedUses.values());
      }
      this._populateProductDropdown();
    } catch {
      // Keep local curated dataset if Firestore rules/network block read
    }
  }

  _bindNavigation() {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
        btn.classList.add("active");
        const tabId = `tab-${btn.dataset.tab}`;
        document.getElementById(tabId)?.classList.add("active");
        if (btn.dataset.tab === "map" && this.mapEngine.map) {
          this.mapEngine.map.resize();
        }
      });
    });

    document.getElementById("langToggleBtn").addEventListener("click", () => {
      this.lang = this.lang === "en" ? "te" : "en";
      const dict = I18N[this.lang];
      document.querySelectorAll("[data-i18n]").forEach((el) => {
        const key = el.dataset.i18n;
        if (dict[key]) el.textContent = dict[key];
      });
    });
  }

  _bindMapControls() {
    document.getElementById("basemapSelect").addEventListener("change", (e) => {
      this.mapEngine.setBasemap(e.target.value);
    });

    document.getElementById("locateMeBtn").addEventListener("click", () => {
      this.mapEngine.centerOnCurrentFix();
    });

    const recordBtn = document.getElementById("recordWalkBtn");
    recordBtn.addEventListener("click", () => {
      const active = this.mapEngine.toggleWalkRecording();
      recordBtn.textContent = active
        ? "Stop Walk Recording"
        : "Start Walk Boundary";
      recordBtn.className = active
        ? "btn btn-danger btn-sm"
        : "btn btn-primary btn-sm";
    });

    const tapBtn = document.getElementById("tapDrawBtn");
    tapBtn.addEventListener("click", () => {
      const enabled = this.mapEngine.toggleTapDrawMode();
      tapBtn.textContent = `Edit / Tap Vertices: ${enabled ? "ON" : "OFF"}`;
    });

    document.getElementById("undoVertexBtn").addEventListener("click", () => {
      this.mapEngine.undoVertex();
    });

    document.getElementById("clearDraftBtn").addEventListener("click", () => {
      this.mapEngine.clearDraft();
    });

    const modal = document.getElementById("saveFieldModal");
    document.getElementById("saveFieldBtn").addEventListener("click", () => {
      const metrics = this.mapEngine.validateAndMeasurePolygon(
        this.mapEngine.draftVertices
      );
      if (!metrics.valid) {
        alert(`Cannot save boundary:\n• ${metrics.errors.join("\n• ")}`);
        return;
      }
      this._populateFarmSelects();
      document.getElementById("modalSummaryText").textContent =
        `Vertices: ${metrics.vertexCount} • Area: ${metrics.areaHectares} ha (${metrics.areaAcres} acres) • Perimeter: ${metrics.perimeterM} m`;
      modal.classList.remove("hidden");
    });

    document.getElementById("cancelSaveFieldBtn").addEventListener("click", () => {
      modal.classList.add("hidden");
    });

    document.getElementById("confirmSaveFieldBtn").addEventListener("click", () => {
      const farmId = document.getElementById("fieldFarmSelect").value;
      const name =
        document.getElementById("fieldNameInput").value.trim() ||
        `Field ${this.fields.length + 1}`;
      const crop = document.getElementById("fieldCropInput").value.trim();
      const metrics = this.mapEngine.validateAndMeasurePolygon(
        this.mapEngine.draftVertices
      );

      if (!metrics.valid) return;

      const existingIdx = this.fields.findIndex(
        (f) => f.id === this.mapEngine.editingFieldId
      );
      const now = new Date().toISOString();

      let savedField;
      if (existingIdx >= 0) {
        const prev = this.fields[existingIdx];
        savedField = {
          ...prev,
          farmId,
          name,
          crop,
          version: (prev.version || 1) + 1,
          coordinates: metrics.closedRing,
          areaHectares: metrics.areaHectares,
          areaAcres: metrics.areaAcres,
          perimeterM: metrics.perimeterM,
          updatedAt: now,
          syncState: "local_pending"
        };
        this.fields[existingIdx] = savedField;
      } else {
        savedField = {
          id: crypto.randomUUID(),
          farmId,
          name,
          crop,
          version: 1,
          coordinates: metrics.closedRing,
          areaHectares: metrics.areaHectares,
          areaAcres: metrics.areaAcres,
          perimeterM: metrics.perimeterM,
          createdAt: now,
          updatedAt: now,
          syncState: "local_pending"
        };
        this.fields.unshift(savedField);
      }

      this._writeStorage(STORAGE_KEYS.FIELDS, this.fields);
      this._enqueueMutation("fields", savedField.id, savedField);
      this._logHistory(
        `Saved field "${savedField.name}" v${savedField.version} (${savedField.areaHectares} ha)`
      );

      this.mapEngine.clearDraft();
      this.mapEngine.renderSavedFields(this.fields);
      this._renderAllLists();
      modal.classList.add("hidden");
      document.getElementById("fieldNameInput").value = "";
    });
  }

  _handleLocationUpdate(info) {
    const badge = document.getElementById("gpsQualityBadge");
    badge.textContent = `GPS: ${info.state}`;
    badge.className = `pill ${info.badgeClass}`;
    document.getElementById("gpsMetricsText").textContent = info.summary;
  }

  _handlePolygonChange(metrics) {
    this.latestPolygonMetrics = metrics;
    const el = document.getElementById("draftMetricsText");
    if (metrics.errors.length > 0 && metrics.vertexCount > 0) {
      el.textContent = `Draft: ${metrics.vertexCount} vertices • Invalid: ${metrics.errors[0]}`;
    } else {
      el.textContent = `Draft Boundary: ${metrics.vertexCount} vertices • ${metrics.areaHectares} ha (${metrics.areaAcres} acres) • Perimeter ${metrics.perimeterM} m`;
    }
  }

  _bindFarmsControls() {
    document.getElementById("createFarmBtn").addEventListener("click", () => {
      const name = document.getElementById("newFarmName").value.trim();
      if (!name) {
        alert("Enter a farm name.");
        return;
      }
      const farm = {
        id: crypto.randomUUID(),
        name,
        village: document.getElementById("newFarmVillage").value.trim(),
        district: document.getElementById("newFarmDistrict").value.trim(),
        state: document.getElementById("newFarmState").value.trim(),
        createdAt: new Date().toISOString(),
        syncState: "local_pending"
      };
      this.farms.unshift(farm);
      this._writeStorage(STORAGE_KEYS.FARMS, this.farms);
      this._enqueueMutation("farms", farm.id, farm);
      this._logHistory(`Created farm "${farm.name}"`);
      this._renderAllLists();

      ["newFarmName", "newFarmVillage", "newFarmDistrict", "newFarmState"].forEach(
        (id) => (document.getElementById(id).value = "")
      );
    });
  }

  _bindScannerControls() {
    const video = document.getElementById("scannerVideo");
    const statusText = document.getElementById("scannerStatusText");

    document.getElementById("startScanBtn").addEventListener("click", async () => {
      if (!("BarcodeDetector" in window)) {
        statusText.textContent =
          "Native BarcodeDetector unsupported in this desktop browser. Enter code manually below.";
        return;
      }
      try {
        this.scannerStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" }
        });
        video.srcObject = this.scannerStream;
        video.classList.remove("hidden");
        await video.play();
        statusText.textContent = "Scanning for QR / EAN / Code-128 pesticide labels…";

        const detector = new window.BarcodeDetector({
          formats: ["qr_code", "ean_13", "ean_8", "code_128", "upc_a"]
        });

        this.scannerTimer = setInterval(async () => {
          if (video.readyState !== video.HAVE_ENOUGH_DATA) return;
          const codes = await detector.detect(video);
          if (codes.length > 0) {
            const raw = codes[0].rawValue;
            document.getElementById("manualCodeInput").value = raw;
            this._stopCameraScanner();
            this._resolveScannedPayload(raw, codes[0].format);
          }
        }, 450);
      } catch (err) {
        statusText.textContent = `Camera permission unavailable (${err.message}). Use manual lookup.`;
      }
    });

    document.getElementById("stopScanBtn").addEventListener("click", () => {
      this._stopCameraScanner();
    });

    document.getElementById("lookupCodeBtn").addEventListener("click", () => {
      const raw = document.getElementById("manualCodeInput").value.trim();
      if (!raw) {
        alert("Enter a barcode, GTIN, or registration number.");
        return;
      }
      this._resolveScannedPayload(raw, "manual_entry");
    });
  }

  _stopCameraScanner() {
    if (this.scannerTimer) clearInterval(this.scannerTimer);
    this.scannerTimer = null;
    if (this.scannerStream) {
      this.scannerStream.getTracks().forEach((t) => t.stop());
      this.scannerStream = null;
    }
    document.getElementById("scannerVideo").classList.add("hidden");
    document.getElementById("scannerStatusText").textContent = "Camera stopped.";
  }

  _resolveScannedPayload(rawPayload, format) {
    const batch = document.getElementById("manualBatchInput").value.trim();
    const expiry = document.getElementById("manualExpiryInput").value;
    const normalized = rawPayload.toLowerCase();

    const matched = this.products.find(
      (p) =>
        p.gtin?.toLowerCase() === normalized ||
        p.registrationNo?.toLowerCase() === normalized ||
        p.id?.toLowerCase() === normalized ||
        p.name?.toLowerCase().includes(normalized)
    );

    const card = document.getElementById("scanResultCard");
    let resolutionState = "decoded_only";

    if (!matched) {
      resolutionState = "not_in_catalogue";
      card.innerHTML = `
        <div class="alert alert-warn">
          <strong>State: not_in_catalogue (decoded_only)</strong><br/>
          Raw Payload: <code>${rawPayload}</code> (${format})<br/>
          No reviewed regulatory record matched this identifier. Do not guess dosage.
        </div>
      `;
    } else {
      const isExpired = expiry && new Date(expiry) < new Date();
      resolutionState = isExpired
        ? "expired"
        : matched.status === "restricted_or_suspended"
          ? "restricted_or_suspended"
          : batch
            ? "batch_recorded"
            : "catalogue_match";

      const alertClass =
        resolutionState === "expired" ||
        resolutionState === "restricted_or_suspended"
          ? "alert-danger"
          : "alert-ok";

      card.innerHTML = `
        <div class="alert ${alertClass}">
          <strong>Verification State: ${resolutionState}</strong><br/>
          <em>Note: QR/barcode match confirms catalogue identity, not physical anti-counterfeit proof.</em>
        </div>
        <div class="list-item mt-sm">
          <strong>${matched.name}</strong>
          <p class="small muted">Active Ingredient: ${matched.activeIngredient} • Formulation: ${matched.formulation}</p>
          <p class="small">Reg. No: <strong>${matched.registrationNo}</strong> • Manufacturer: ${matched.manufacturer}</p>
          <p class="small">Batch: ${batch || "Not entered"} • Expiry: ${expiry || "Not entered"}</p>
          <p class="small muted">Source: ${matched.sourceDoc} (Reviewed by ${matched.reviewedBy} on ${matched.verifiedDate})</p>
        </div>
      `;

      // Pre-select product in Validation tab
      document.getElementById("valProductSelect").value = matched.id;
    }

    const scanRecord = {
      id: crypto.randomUUID(),
      rawPayload,
      format,
      batch,
      expiry,
      resolutionState,
      productId: matched?.id || null,
      scannedAt: new Date().toISOString()
    };
    this._enqueueMutation("scans", scanRecord.id, scanRecord);
    this._logHistory(`Scanned "${rawPayload}" → ${resolutionState}`);
  }

  _bindValidationControls() {
    document.getElementById("valFieldSelect").addEventListener("change", (e) => {
      const field = this.fields.find((f) => f.id === e.target.value);
      if (field) {
        document.getElementById("calcAreaInput").value = field.areaHectares;
      }
    });

    document.getElementById("runValidationBtn").addEventListener("click", () => {
      const crop = document.getElementById("valCropSelect").value;
      const target = document.getElementById("valTargetSelect").value;
      const productId = document.getElementById("valProductSelect").value;
      const method = document.getElementById("valMethodSelect").value;

      const product = this.products.find((p) => p.id === productId);
      const outcomeEl = document.getElementById("validationOutcomeCard");
      const calcSection = document.getElementById("calculatorSection");
      const lockNotice = document.getElementById("calculatorLockNotice");

      this.activeApprovedUse = null;
      this.activeValidatedProduct = null;
      calcSection.classList.add("disabled-panel");
      lockNotice.classList.remove("hidden");

      if (!product) {
        outcomeEl.innerHTML = `<div class="alert alert-danger"><strong>insufficient_data:</strong> Product record not found.</div>`;
        return;
      }

      if (product.status === "restricted_or_suspended") {
        outcomeEl.innerHTML = `
          <div class="alert alert-danger">
            <strong>expired_or_restricted:</strong> ${product.name} is restricted/suspended (${product.sourceDoc}). Dosage calculation blocked.
          </div>
        `;
        this._logHistory(`Validation blocked (${product.name}): expired_or_restricted`);
        return;
      }

      const productUses = this.approvedUses.filter((u) => u.productId === product.id);
      if (productUses.length === 0) {
        outcomeEl.innerHTML = `<div class="alert alert-warn"><strong>product_registered_use_not_found:</strong> No reviewed label uses in catalogue.</div>`;
        return;
      }

      const cropUses = productUses.filter(
        (u) => u.crop.toLowerCase() === crop.toLowerCase()
      );
      if (cropUses.length === 0) {
        outcomeEl.innerHTML = `<div class="alert alert-danger"><strong>crop_mismatch:</strong> ${product.name} is not approved for <strong>${crop}</strong> in reviewed records.</div>`;
        this._logHistory(`Validation mismatch: ${product.name} not approved for ${crop}`);
        return;
      }

      const exactUse = cropUses.find(
        (u) =>
          u.target.toLowerCase() === target.toLowerCase() &&
          u.formulation === product.formulation &&
          u.method === method
      );

      if (!exactUse) {
        outcomeEl.innerHTML = `<div class="alert alert-danger"><strong>target_mismatch:</strong> Not approved for target <strong>${target}</strong> via ${method} on ${crop}.</div>`;
        this._logHistory(`Validation mismatch: ${product.name} vs ${target} on ${crop}`);
        return;
      }

      // Exact approved_use_match
      this.activeApprovedUse = exactUse;
      this.activeValidatedProduct = product;
      calcSection.classList.remove("disabled-panel");
      lockNotice.classList.add("hidden");

      outcomeEl.innerHTML = `
        <div class="alert alert-ok">
          <strong>Outcome: approved_use_match</strong><br/>
          Source Label Dose: <strong>${exactUse.doseValue} ${exactUse.doseUnit} (${exactUse.doseBasis})</strong> • Water: ${exactUse.waterVolumePerHa} L/ha<br/>
          PHI: <strong>${exactUse.phiDays} days</strong> • REI: <strong>${exactUse.reiHours} hours</strong><br/>
          <span class="small">Reference: ${exactUse.sourceRef} • ${product.sourceDoc}</span>
        </div>
        <div class="list-item mt-sm small">
          <strong>Mandatory PPE &amp; Restrictions:</strong> ${exactUse.ppeText} ${exactUse.restrictions}
        </div>
      `;
      this._logHistory(`Validated approved_use_match: ${product.name} for ${crop} / ${target}`);
    });

    document.getElementById("runCalcBtn").addEventListener("click", () => {
      if (!this.activeApprovedUse || !this.activeValidatedProduct) return;

      const areaHa = parseFloat(document.getElementById("calcAreaInput").value) || 0;
      const tankCapL = parseFloat(document.getElementById("calcTankCapacityInput").value) || 16;
      const unitPrice = parseFloat(document.getElementById("calcProductPriceInput").value) || 0;
      const laborCost = parseFloat(document.getElementById("calcLaborCostInput").value) || 0;
      const lossAvoidedRaw = document.getElementById("calcLossAvoidedInput").value.trim();

      if (areaHa <= 0) {
        alert("Planned area must be greater than 0 ha.");
        return;
      }

      const use = this.activeApprovedUse;
      const requiredProductQty = Number((use.doseValue * areaHa).toFixed(2));
      const totalWaterL = Number((use.waterVolumePerHa * areaHa).toFixed(1));
      const tankFills = Math.ceil(totalWaterL / tankCapL);
      const dosePerTank = Number((requiredProductQty / tankFills).toFixed(2));

      // Assumes price entered per 1000 mL/g (1 L or 1 kg pack) for indicative cost
      const productCost = Number(((requiredProductQty / 1000) * unitPrice).toFixed(2));
      const totalTreatmentCost = Number((productCost + laborCost).toFixed(2));

      let economicsHtml = `
        <p class="small muted">Estimated Crop Loss Avoided: <strong>Unavailable</strong> (enter field-specific loss estimate to compute indicative net benefit).</p>
      `;
      if (lossAvoidedRaw !== "" && !Number.isNaN(parseFloat(lossAvoidedRaw))) {
        const lossAvoided = parseFloat(lossAvoidedRaw);
        const netBenefit = Number((lossAvoided - totalTreatmentCost).toFixed(2));
        economicsHtml = `
          <p class="small">Indicative Net Benefit (Loss Avoided − Treatment Cost): <strong>₹${netBenefit}</strong> <em>(Indicative estimate only; not guaranteed profit)</em></p>
        `;
      }

      document.getElementById("calcResultCard").innerHTML = `
        <div class="list-item">
          <strong>Label Mixing Plan (${this.activeValidatedProduct.name})</strong>
          <p class="small">Source Basis: ${use.doseValue} ${use.doseUnit}/ha • Planned Area: ${areaHa} ha</p>
          <p>Total Product Required: <strong>${requiredProductQty} ${use.doseUnit}</strong></p>
          <p>Total Spray Water: <strong>${totalWaterL} L</strong> across <strong>${tankFills} tank fill(s)</strong> (${tankCapL} L/tank → ~${dosePerTank} ${use.doseUnit}/tank)</p>
          <p>Estimated Treatment Cost: <strong>₹${totalTreatmentCost}</strong> (Product ₹${productCost} + Input/Labour ₹${laborCost})</p>
          ${economicsHtml}
          <p class="small alert alert-warn mt-sm">
            <strong>Safety Gate:</strong> PHI ${use.phiDays} days • REI ${use.reiHours} hrs • ${use.ppeText}
          </p>
        </div>
      `;

      this._logHistory(
        `Calculated mix: ${requiredProductQty} ${use.doseUnit} for ${areaHa} ha (${tankFills} tanks)`
      );
    });
  }

  _bindTelemetryControls() {
    const simBtn = document.getElementById("toggleSimBtn");
    simBtn.addEventListener("click", () => {
      if (this.simTimer) {
        clearInterval(this.simTimer);
        this.simTimer = null;
        simBtn.textContent = "Start Simulated Spray Feed";
        return;
      }

      simBtn.textContent = "Stop Simulated Feed";
      this.simTimer = setInterval(() => {
        this.simSeq += 1;
        const pressure = Number((3.8 + Math.random() * 0.7).toFixed(2));
        const flow = Number((1.15 + Math.random() * 0.25).toFixed(2));
        this.simTankL = Math.max(0, Number((this.simTankL - flow / 60).toFixed(2)));

        document.getElementById("simPressureVal").textContent = `${pressure} bar`;
        document.getElementById("simFlowVal").textContent = `${flow} L/min`;
        document.getElementById("simTankVal").textContent = `${this.simTankL} L`;
        document.getElementById("simSeqVal").textContent = `#${this.simSeq}`;

        const envelope = {
          device_id: "AAPLIO-SIM-001",
          boot_id: "BOOT-2026-WEB",
          sequence: this.simSeq,
          event_id: `AAPLIO-SIM-001-${this.simSeq}`,
          event_time_utc: new Date().toISOString(),
          sensor_type: "sprayer_bundle",
          pressure_bar: pressure,
          flow_lpm: flow,
          tank_l: this.simTankL,
          quality: "valid",
          firmware_version: "0.1.0-sim"
        };

        // Deduplicated enqueue by deterministic event_id
        this._enqueueMutation("telemetry_events", envelope.event_id, envelope);
      }, 2000);
    });

    document.getElementById("syncNowBtn").addEventListener("click", () => {
      this.processSyncQueue();
    });
  }

  _enqueueMutation(collectionName, docId, payload) {
    const idx = this.syncQueue.findIndex(
      (item) => item.collectionName === collectionName && item.docId === docId
    );
    const entry = {
      idempotencyKey: `${collectionName}:${docId}`,
      collectionName,
      docId,
      payload,
      syncState: "local_pending",
      queuedAt: new Date().toISOString()
    };
    if (idx >= 0) {
      this.syncQueue[idx] = entry;
    } else {
      this.syncQueue.push(entry);
    }
    this._writeStorage(STORAGE_KEYS.SYNC_QUEUE, this.syncQueue);
    this._updateSyncBadge();
  }

  async processSyncQueue() {
    this._updateSyncBadge();
    if (!navigator.onLine || !this.currentUser || this.syncQueue.length === 0) {
      return;
    }

    const remaining = [];
    for (const item of this.syncQueue) {
      try {
        const ref = firebaseSdk.doc(db, item.collectionName, item.docId);
        await firebaseSdk.setDoc(
          ref,
          {
            ...item.payload,
            ownerId: this.currentUser.uid,
            syncedAt: firebaseSdk.serverTimestamp()
          },
          { merge: true }
        );
      } catch {
        item.syncState = "sync_failed";
        remaining.push(item);
      }
    }

    this.syncQueue = remaining;
    this._writeStorage(STORAGE_KEYS.SYNC_QUEUE, this.syncQueue);

    if (remaining.length === 0) {
      this.fields = this.fields.map((f) => ({ ...f, syncState: "synced" }));
      this._writeStorage(STORAGE_KEYS.FIELDS, this.fields);
      this._renderAllLists();
    }
    this._updateSyncBadge();
  }

  _updateNetworkStatus() {
    const badge = document.getElementById("netStatusBadge");
    if (navigator.onLine) {
      badge.textContent = "Online";
      badge.className = "pill pill-ok";
    } else {
      badge.textContent = "Offline (Local Cache Active)";
      badge.className = "pill pill-warn";
    }
  }

  _updateSyncBadge() {
    const badge = document.getElementById("syncStatusBadge");
    if (this.syncQueue.length === 0) {
      badge.textContent = "Synced";
      badge.className = "pill pill-ok";
    } else {
      badge.textContent = `Pending Sync (${this.syncQueue.length})`;
      badge.className = "pill pill-warn";
    }
  }

  _renderAllLists() {
    this._populateFarmSelects();
    this._populateProductDropdown();

    const farmsEl = document.getElementById("farmsListContainer");
    farmsEl.innerHTML = this.farms
      .map(
        (f) => `
      <div class="list-item">
        <strong>${f.name}</strong>
        <div class="small muted">${[f.village, f.district, f.state].filter(Boolean).join(", ") || "Location details not set"}</div>
      </div>
    `
      )
      .join("");

    const fieldsEl = document.getElementById("savedFieldsListContainer");
    if (this.fields.length === 0) {
      fieldsEl.innerHTML = `<p class="muted small">No saved fields yet. Go to <strong>1. Home / Map</strong> to record or draw a field boundary.</p>`;
    } else {
      fieldsEl.innerHTML = this.fields
        .map(
          (field) => `
        <div class="list-item space-between">
          <div>
            <strong>${field.name}</strong> <span class="pill pill-neutral">v${field.version}</span>
            <span class="pill ${field.syncState === "synced" ? "pill-ok" : "pill-warn"}">${field.syncState}</span>
            <div class="small muted">Area: ${field.areaHectares} ha (${field.areaAcres} acres) • Perimeter: ${field.perimeterM} m • Crop: ${field.crop || "Unassigned"}</div>
          </div>
          <button class="btn btn-secondary btn-sm edit-field-btn" data-id="${field.id}" type="button">Edit on Map</button>
        </div>
      `
        )
        .join("");

      fieldsEl.querySelectorAll(".edit-field-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetField = this.fields.find((f) => f.id === btn.dataset.id);
          if (!targetField) return;
          this.mapEngine.loadFieldForEditing(targetField);
          document.querySelector('.nav-btn[data-tab="map"]')?.click();
        });
      });
    }

    const histEl = document.getElementById("historyListContainer");
    histEl.innerHTML =
      this.history.length === 0
        ? `<p class="muted small">No activity recorded yet.</p>`
        : this.history
            .slice(0, 25)
            .map(
              (h) => `
          <div class="list-item small">
            <strong>${h.message}</strong>
            <div class="muted">${new Date(h.timestamp).toLocaleString()}</div>
          </div>
        `
            )
            .join("");
  }

  _populateFarmSelects() {
    const options = this.farms
      .map((f) => `<option value="${f.id}">${f.name}</option>`)
      .join("");
    document.getElementById("fieldFarmSelect").innerHTML = options;

    const valFieldSel = document.getElementById("valFieldSelect");
    if (this.fields.length === 0) {
      valFieldSel.innerHTML = `<option value="">Manual Area Entry (No saved fields)</option>`;
    } else {
      valFieldSel.innerHTML = this.fields
        .map(
          (f) =>
            `<option value="${f.id}">${f.name} (${f.areaHectares} ha)</option>`
        )
        .join("");
      document.getElementById("calcAreaInput").value = this.fields[0].areaHectares;
    }
  }

  _populateProductDropdown() {
    const sel = document.getElementById("valProductSelect");
    if (!sel) return;
    sel.innerHTML = this.products
      .map(
        (p) =>
          `<option value="${p.id}">${p.name} [${p.formulation}] — ${p.registrationNo}</option>`
      )
      .join("");
  }

  _logHistory(message) {
    this.history.unshift({
      id: crypto.randomUUID(),
      message,
      timestamp: new Date().toISOString()
    });
    this._writeStorage(STORAGE_KEYS.HISTORY, this.history.slice(0, 100));
    this._renderAllLists();
  }

  _readStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  _writeStorage(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }
}

const appInstance = new AaplioApp();
appInstance.init();