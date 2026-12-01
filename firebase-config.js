import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAnalytics, isSupported } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-analytics.js";
import {
  getAuth,
  signInAnonymously,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  getDocs,
  addDoc,
  query,
  where,
  orderBy,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDtsZntx30ISr2mQGJEWWgsAXTnLRqP3eQ",
  authDomain: "church-wifi-prank.firebaseapp.com",
  projectId: "church-wifi-prank",
  storageBucket: "church-wifi-prank.firebasestorage.app",
  messagingSenderId: "638083084268",
  appId: "1:638083084268:web:e884ddff9eee0663885ac9",
  measurementId: "G-VNQDKL3850"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

export let analytics = null;
isSupported()
  .then((supported) => {
    if (supported) {
      analytics = getAnalytics(app);
    }
  })
  .catch(() => {
    analytics = null;
  });

export const firebaseSdk = {
  signInAnonymously,
  onAuthStateChanged,
  collection,
  doc,
  setDoc,
  getDocs,
  addDoc,
  query,
  where,
  orderBy,
  serverTimestamp
};