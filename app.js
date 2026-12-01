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

// Core UI Containers
const authLoading = document.getElementById("auth-loading");
const authSection = document.getElementById("auth-section");
const farmerWorkspace = document.getElementById("farmer-workspace");
const userWorkspace = document.getElementById("user-workspace");
const userControls = document.getElementById("user-controls");
const navUserName = document.getElementById("nav-user-name");
const navRoleBadge = document.getElementById("nav-role-badge");
const authAlert = document.getElementById("auth-alert");

// Tabs, Role Cards & Forms
const tabLogin = document.getElementById("tab-login");
const tabRegister = document.getElementById("tab-register");
const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const btnLogout = document.getElementById("btn-logout");
const roleInput = document.getElementById("reg-role");
const roleOptions = document.querySelectorAll(".role-option");

function showAlert(message) {
  authAlert.textContent = message;
  authAlert.classList.remove("hidden");
}

function clearAlert() {
  authAlert.textContent = "";
  authAlert.classList.add("hidden");
}

// Interactive Role Card Selection
roleOptions.forEach((btn) => {
  btn.addEventListener("click", () => {
    roleOptions.forEach((item) => item.classList.remove("active"));
    btn.classList.add("active");
    roleInput.value = btn.dataset.role;
  });
});

// Switch between Login and Register tabs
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

// Handle Login
loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert();
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;

  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    showAlert(err.message);
  }
});

// Handle Registration (Farmer or General User)
registerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert();

  const fullName = document.getElementById("reg-name").value.trim();
  const role = roleInput.value;
  const email = document.getElementById("reg-email").value.trim();
  const password = document.getElementById("reg-password").value;

  if (!["farmer", "user"].includes(role)) {
    showAlert("Please select a valid role (Farmer or General User).");
    return;
  }

  try {
    const credential = await createUserWithEmailAndPassword(auth, email, password);
    await setDoc(doc(db, "users", credential.user.uid), {
      uid: credential.user.uid,
      fullName,
      email,
      role,
      createdAt: serverTimestamp()
    });
  } catch (err) {
    showAlert(err.message);
  }
});

// Handle Logout
btnLogout.addEventListener("click", async () => {
  await signOut(auth);
});

// Observe Authentication State & Route by Role
onAuthStateChanged(auth, async (user) => {
  authLoading.classList.add("hidden");
  farmerWorkspace.classList.add("hidden");
  userWorkspace.classList.add("hidden");

  if (!user) {
    userControls.classList.add("hidden");
    authSection.classList.remove("hidden");
    window.APPLIQ_SESSION = null;
    return;
  }

  try {
    const profileSnap = await getDoc(doc(db, "users", user.uid));
    if (!profileSnap.exists()) {
      await signOut(auth);
      showAlert("Account profile record not found in Firestore.");
      return;
    }

    const profile = profileSnap.data();

    // Keep Admin accounts isolated to the local Admin Portal
    if (profile.role === "admin") {
      await signOut(auth);
      showAlert("Administrator accounts must sign in via the local Admin Console.");
      return;
    }

    window.APPLIQ_SESSION = { user, profile };

    const displayName = profile.fullName || user.email;
    authSection.classList.add("hidden");
    userControls.classList.remove("hidden");
    navUserName.textContent = displayName;
    navRoleBadge.textContent = profile.role;

    if (profile.role === "farmer") {
      const greetingEl = document.getElementById("farmer-greeting-name");
      if (greetingEl) greetingEl.textContent = displayName;
      farmerWorkspace.classList.remove("hidden");
    } else {
      const greetingEl = document.getElementById("user-greeting-name");
      if (greetingEl) greetingEl.textContent = displayName;
      userWorkspace.classList.remove("hidden");
    }
  } catch (err) {
    showAlert("Error loading APPLIQ profile: " + err.message);
  }
});