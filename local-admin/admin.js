import { auth, db, firebaseSdk } from "../firebase-config.js";

const KEYS = {
  CUSTOM_PRODUCTS: "aaplio_admin_products_v1",
  CUSTOM_USES: "aaplio_admin_uses_v1"
};

function readLocal(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "[]");
  } catch {
    return [];
  }
}

function writeLocal(key, items) {
  localStorage.setItem(key, JSON.stringify(items));
}

const statusEl = document.getElementById("adminSyncStatus");
const useProductSelect = document.getElementById("useProductSelect");
const recordsList = document.getElementById("adminRecordsList");

let customProducts = readLocal(KEYS.CUSTOM_PRODUCTS);
let customUses = readLocal(KEYS.CUSTOM_USES);

async function initAdmin() {
  renderAdminState();
  try {
    firebaseSdk.onAuthStateChanged(auth, async (user) => {
      if (!user) {
        await firebaseSdk.signInAnonymously(auth);
      } else {
        statusEl.textContent = "Connected (Local + Firestore)";
        statusEl.className = "pill pill-ok";
      }
    });
  } catch {
    statusEl.textContent = "Local Cache Mode";
    statusEl.className = "pill pill-warn";
  }
}

function renderAdminState() {
  const baselineChoices = [
    { id: "PROD-001", name: "Coragen (Chlorantraniliprole 18.5% SC)", formulation: "SC" },
    { id: "PROD-002", name: "Chess (Pymetrozine 50% WG)", formulation: "WG" }
  ];
  const allProducts = [...baselineChoices, ...customProducts];

  useProductSelect.innerHTML = allProducts
    .map(
      (p) =>
        `<option value="${p.id}" data-formulation="${p.formulation}">${p.name} [${p.formulation}]</option>`
    )
    .join("");

  recordsList.innerHTML =
    customProducts.length === 0 && customUses.length === 0
      ? `<p class="muted small">No custom reviewed records published yet.</p>`
      : [
          ...customProducts.map(
            (p) => `
          <div class="list-item">
            <strong>[Product] ${p.name}</strong> (${p.registrationNo}) — Status: <strong>${p.status}</strong>
            <div class="small muted">Source: ${p.sourceDoc} • Reviewed by ${p.reviewedBy}</div>
          </div>
        `
          ),
          ...customUses.map(
            (u) => `
          <div class="list-item">
            <strong>[Approved Use] ${u.crop} → ${u.target}</strong> (${u.doseValue} ${u.doseUnit}/ha, ${u.waterVolumePerHa} L/ha)
            <div class="small muted">Product ID: ${u.productId} • PHI: ${u.phiDays}d • Ref: ${u.sourceRef}</div>
          </div>
        `
          )
        ].join("");
}

document.getElementById("productForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = `PROD-${Date.now()}`;
  const status = document.getElementById("prodStatus").value;
  const record = {
    id,
    name: document.getElementById("prodName").value.trim(),
    formulation: document.getElementById("prodFormulation").value.trim().toUpperCase(),
    registrationNo: document.getElementById("prodRegNo").value.trim(),
    activeIngredient: document.getElementById("prodIngredient").value.trim(),
    gtin: document.getElementById("prodGtin").value.trim(),
    manufacturer: document.getElementById("prodManufacturer").value.trim(),
    status,
    verificationState: status === "active" ? "catalogue_match" : "restricted_or_suspended",
    sourceDoc: document.getElementById("prodSourceDoc").value.trim(),
    reviewedBy: document.getElementById("prodReviewer").value.trim(),
    verifiedDate: new Date().toISOString().slice(0, 10)
  };

  customProducts.unshift(record);
  writeLocal(KEYS.CUSTOM_PRODUCTS, customProducts);
  renderAdminState();
  e.target.reset();

  try {
    await firebaseSdk.setDoc(firebaseSdk.doc(db, "products", id), record);
    await firebaseSdk.addDoc(firebaseSdk.collection(db, "audit_events"), {
      action: "publish_product",
      entityId: id,
      reviewer: record.reviewedBy,
      createdAt: firebaseSdk.serverTimestamp()
    });
  } catch {
    // Saved in localStorage immediately; Firestore sync requires reviewer role in firestore.rules
  }
});

document.getElementById("approvedUseForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const selectedOpt = useProductSelect.selectedOptions[0];
  const id = `USE-${Date.now()}`;
  const record = {
    id,
    productId: useProductSelect.value,
    formulation: selectedOpt?.dataset.formulation || "SC",
    crop: document.getElementById("useCrop").value.trim(),
    target: document.getElementById("useTarget").value.trim(),
    method: document.getElementById("useMethod").value,
    doseValue: parseFloat(document.getElementById("useDoseVal").value),
    doseUnit: document.getElementById("useDoseUnit").value,
    doseBasis: "per_hectare",
    waterVolumePerHa: parseFloat(document.getElementById("useWaterHa").value),
    phiDays: parseInt(document.getElementById("usePhiDays").value, 10),
    reiHours: parseInt(document.getElementById("useReiHours").value, 10),
    ppeText: document.getElementById("usePpe").value.trim(),
    restrictions: "Follow approved label timing and local agricultural advisory.",
    sourceRef: document.getElementById("useSourceRef").value.trim()
  };

  customUses.unshift(record);
  writeLocal(KEYS.CUSTOM_USES, customUses);
  renderAdminState();
  e.target.reset();

  try {
    await firebaseSdk.setDoc(firebaseSdk.doc(db, "approved_uses", id), record);
  } catch {
    // Saved in localStorage immediately
  }
});

initAdmin();