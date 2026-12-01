import { auth, db } from "./firebase-config.js";
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

// Elements
const authModal = document.getElementById("auth-modal");
const btnOpenAuth = document.getElementById("btn-open-auth");
const btnCloseAuth = document.getElementById("btn-close-auth");
const btnHeroCta = document.getElementById("btn-hero-cta");
const heroCtaText = document.getElementById("hero-cta-text");
const heroSessionStatus = document.getElementById("hero-session-status");
const heroTitle = document.getElementById("hero-title");
const userControls = document.getElementById("user-controls");
const navRoleTag = document.getElementById("nav-role-tag");
const userAvatarCircle = document.getElementById("user-avatar-circle");
const btnLogout = document.getElementById("btn-logout");
const toastEl = document.getElementById("toast");

// Modal Tabs & Forms
const tabLogin = document.getElementById("tab-login");
const tabRegister = document.getElementById("tab-register");
const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const authAlert = document.getElementById("auth-alert");
const roleInput = document.getElementById("reg-role");
const roleCardBtns = document.querySelectorAll(".role-card-btn");

// Filtering & Role Switcher
const switchBtns = document.querySelectorAll(".switch-btn");
const filterChips = document.querySelectorAll(".filter-chip");
const moduleCards = document.querySelectorAll(".hm-card");
const modulesCountLabel = document.getElementById("modules-count-label");
const btnResetFilters = document.getElementById("btn-reset-filters");
const btnLangToggle = document.getElementById("btn-lang-toggle");

let activeRoleView = "farmer";
let activeCategory = "all";
let currentLang = "en";

// Bilingual Labels (English & Telugu)
const i18n = {
  en: {
    langBtn: "తెలుగు",
    topEyebrow: "FIELD MAPPING & SAFE SPRAY PLATFORM",
    topSub: "One platform. Farmers, verified labels and transparent spray calculations.",
    heroEyebrow: "PRECISION FIELD & LABEL PLATFORM",
    heroTitle: "Map your farm accurately, verify every spray.",
    heroSubtitle: "Record GPS field boundaries, check approved crop–pest labels and calculate safe tank mixes for your fields.",
    activityTitle: "What are you planning to do?"
  },
  te: {
    langBtn: "English",
    topEyebrow: "పొలాల మ్యాపింగ్ & సురక్షిత పిచికారీ వేదిక",
    topSub: "ఒకే వేదిక. రైతులు, ధృవీకరించబడిన లేబుల్స్ మరియు ఖచ్చితమైన మందుల లెక్కలు.",
    heroEyebrow: "ఖచ్చితమైన ఫీల్డ్ & లేబుల్ ప్లాట్‌ఫారమ్",
    heroTitle: "మీ పొలాన్ని ఖచ్చితంగా మ్యాప్ చేయండి, ప్రతి పిచికారీని సరిచూడండి.",
    heroSubtitle: "GPS పొలాల సరిహద్దులను నమోదు చేయండి, ఆమోదించబడిన పంట–తెగులు లేబుళ్లను తనిఖీ చేయండి.",
    activityTitle: "మీరు ఏమి చేయాలనుకుంటున్నారు?"
  }
};

btnLangToggle.addEventListener("click", () => {
  currentLang = currentLang === "en" ? "te" : "en";
  const dict = i18n[currentLang];
  btnLangToggle.textContent = dict.langBtn;
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (dict[key] && !(key === "heroTitle" && window.APPLIQ_SESSION)) {
      el.textContent = dict[key];
    }
  });
});

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  setTimeout(() => toastEl.classList.add("hidden"), 3200);
}

function showAlert(msg) {
  authAlert.textContent = msg;
  authAlert.classList.remove("hidden");
}

function clearAlert() {
  authAlert.textContent = "";
  authAlert.classList.add("hidden");
}

function openAuthModal(mode = "login") {
  clearAlert();
  authModal.classList.remove("hidden");
  if (mode === "register") {
    tabRegister.click();
  } else {
    tabLogin.click();
  }
}

function closeAuthModal() {
  authModal.classList.add("hidden");
}

btnOpenAuth.addEventListener("click", () => openAuthModal("login"));
btnCloseAuth.addEventListener("click", closeAuthModal);
authModal.addEventListener("click", (e) => {
  if (e.target === authModal) closeAuthModal();
});

// Modal Tab Switching
tabLogin.addEventListener("click", () => {
  clearAlert();
  tabLogin.classList.add("active");
  tabRegister.classList.remove("active");
  loginForm.classList.remove("hidden");
  registerForm.classList.add("hidden");
});

tabRegister.addEventListener("click", () => {
  clearAlert();
  tabRegister.classList.add("active");
  tabLogin.classList.remove("active");
  registerForm.classList.remove("hidden");
  loginForm.classList.add("hidden");
});

// Role Card Selection inside Register Form
roleCardBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    roleCardBtns.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    roleInput.value = btn.dataset.role;
  });
});

// Filter Module Cards by Role & Activity
function applyModuleFilters() {
  let visibleCount = 0;
  moduleCards.forEach((card) => {
    const roles = (card.dataset.roles || "").split(",");
    const category = card.dataset.category;
    const roleMatch = roles.includes(activeRoleView);
    const catMatch = activeCategory === "all" || category === activeCategory;

    if (roleMatch && catMatch) {
      card.classList.remove("hidden");
      visibleCount++;
    } else {
      card.classList.add("hidden");
    }
  });

  const labelRole = activeRoleView === "farmer" ? "Farmer" : "General User";
  modulesCountLabel.textContent = `${visibleCount} module${visibleCount === 1 ? "" : "s"} available for ${labelRole} view`;
}

// Top Farmer / User Pill Switch
switchBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    switchBtns.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeRoleView = btn.dataset.viewRole;
    applyModuleFilters();
  });
});

// Activity Filter Chips
filterChips.forEach((chip) => {
  chip.addEventListener("click", () => {
    filterChips.forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    activeCategory = chip.dataset.filter;
    applyModuleFilters();
  });
});

btnResetFilters.addEventListener("click", () => {
  activeCategory = "all";
  filterChips.forEach((c) => c.classList.toggle("active", c.dataset.filter === "all"));
  applyModuleFilters();
});

// Hero CTA & Card Action Buttons
btnHeroCta.addEventListener("click", () => {
  if (!window.APPLIQ_SESSION) {
    openAuthModal("login");
  } else {
    document.getElementById("modules-grid").scrollIntoView({ behavior: "smooth" });
  }
});

document.querySelectorAll(".card-action-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!window.APPLIQ_SESSION) {
      openAuthModal("login");
    } else {
      showToast(`${btn.dataset.module} module selected — ready for next build step.`);
    }
  });
});

// Firebase Login
loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert();
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;

  try {
    await signInWithEmailAndPassword(auth, email, password);
    closeAuthModal();
  } catch (err) {
    showAlert(err.message);
  }
});

// Firebase Registration
registerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert();

  const fullName = document.getElementById("reg-name").value.trim();
  const role = roleInput.value;
  const email = document.getElementById("reg-email").value.trim();
  const password = document.getElementById("reg-password").value;

  if (!["farmer", "user"].includes(role)) {
    showAlert("Invalid account role selected.");
    return;
  }

  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    await setDoc(doc(db, "users", cred.user.uid), {
      uid: cred.user.uid,
      fullName,
      email,
      role,
      createdAt: serverTimestamp()
    });
    closeAuthModal();
    showToast(`Welcome to APPLIQ, ${fullName}!`);
  } catch (err) {
    showAlert(err.message);
  }
});

// Firebase Logout
btnLogout.addEventListener("click", async () => {
  await signOut(auth);
  showToast("Signed out of APPLIQ.");
});

// Auth State Observer
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.APPLIQ_SESSION = null;
    btnOpenAuth.classList.remove("hidden");
    userControls.classList.add("hidden");
    userAvatarCircle.textContent = "AP";
    heroTitle.textContent = i18n[currentLang].heroTitle;
    heroSessionStatus.textContent = "Guest (Sign in required)";
    heroCtaText.textContent = "Sign in to start";
    applyModuleFilters();
    return;
  }

  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (!snap.exists()) {
      await signOut(auth);
      showAlert("User profile not found in Firestore.");
      return;
    }

    const profile = snap.data();

    if (profile.role === "admin") {
      await signOut(auth);
      openAuthModal("login");
      showAlert("Admin accounts must sign in on the local Admin Console.");
      return;
    }

    window.APPLIQ_SESSION = { user, profile };

    const displayName = profile.fullName || user.email;
    const initials = displayName
      .split(" ")
      .map((p) => p[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();

    btnOpenAuth.classList.add("hidden");
    userControls.classList.remove("hidden");
    navRoleTag.textContent = profile.role.toUpperCase();
    userAvatarCircle.textContent = initials || "AP";

    heroTitle.textContent = `Namaste, ${displayName}.`;
    heroSessionStatus.textContent = `Active (${profile.role.toUpperCase()})`;
    heroCtaText.textContent = "Explore tools";

    // Automatically switch view to the signed-in user's role
    activeRoleView = profile.role === "farmer" ? "farmer" : "user";
    switchBtns.forEach((b) =>
      b.classList.toggle("active", b.dataset.viewRole === activeRoleView)
    );
    applyModuleFilters();
  } catch (err) {
    showToast("Profile load error: " + err.message);
  }
});

// Initial render
applyModuleFilters();