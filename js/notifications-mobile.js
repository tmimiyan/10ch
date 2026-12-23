// OneSignal notification permission flow with mobile and iOS guidance.
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { auth } from "./firebase.js";
import { doc, onSnapshot, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { db } from "./firebase.js";
import { registerNotificationDevice } from "./notification-devices.js?v=20260802-3";
import { $, showToast } from "./util.js";

const ONESIGNAL_APP_ID = "71ca2f3d-df06-4b33-b3e9-5b9d1ef60e76";
let sdk = null;
let currentUser = () => auth.currentUser;
let initialized = false;
let notificationsEnabled = true;
let stopProfileListener = null;

function isAppleMobile() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || Boolean(navigator.standalone);
}

function setButton(label, disabled = false) {
  const button = $(".notification-button");
  if (!button) return;
  button.textContent = label;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.disabled = disabled;
}

async function registerCurrentDevice(user = currentUser()) {
  const subscriptionId = sdk?.User?.PushSubscription?.id;
  if (user && subscriptionId && sdk?.User?.PushSubscription?.optedIn) {
    await registerNotificationDevice(user, subscriptionId);
  }
}

// Firebase UID と OneSignal のユーザーを結び付ける。Worker はこの UID 宛てに
// 配信するため、ブラウザが購読を作り直した場合でも古い購読 ID に依存しない。
async function syncOneSignalUser(user) {
  if (!sdk) return;
  if (user) {
    await sdk.login(user.uid);
    await registerCurrentDevice(user);
  } else {
    await sdk.logout();
  }
}

async function refreshButton() {
  if (Notification.permission === "granted" && sdk?.User?.PushSubscription?.optedIn) {
    setButton(notificationsEnabled ? "通知オン" : "通知オフ");
    await registerCurrentDevice().catch(console.warn);
  }
}

async function toggleDeliverySetting() {
  const user = currentUser();
  if (!user) { showToast("通知設定にはログインが必要です。"); return; }
  try {
    await setDoc(doc(db, "profiles", user.uid), { notificationsEnabled: !notificationsEnabled, updatedAt: serverTimestamp() }, { merge: true });
    showToast(!notificationsEnabled ? "通知をオンにしました。" : "通知をオフにしました。");
  } catch (error) { console.warn(error); showToast("通知設定を変更できませんでした。"); }
}

async function requestPermission() {
  if (Notification.permission === "granted" && sdk?.User?.PushSubscription?.optedIn) { await toggleDeliverySetting(); return; }
  if (isAppleMobile() && !isStandalone()) {
    showToast("iPhone・iPadではSafariの共有メニューから「ホーム画面に追加」後、ホーム画面のアイコンから開いてください。");
    return;
  }
  if (!sdk) {
    showToast("通知サービスを準備中です。数秒後にもう一度押してください。");
    return;
  }
  if (Notification.permission === "denied") {
    showToast("端末またはブラウザ設定で、このサイトの通知を許可してください。");
    return;
  }
  try {
    await sdk.Notifications.requestPermission();
    await refreshButton();
    showToast(Notification.permission === "granted" ? "通知を許可しました。" : "通知はまだ許可されていません。");
  } catch (error) {
    console.warn("OneSignal permission request failed", error);
    showToast("通知の許可を開始できませんでした。ブラウザ設定を確認してください。");
  }
}

export function initNotifications(getUser = () => auth.currentUser) {
  currentUser = getUser;
  const button = $(".notification-button");
  if (!button || initialized) return;
  initialized = true;
  button.addEventListener("click", requestPermission, { passive: true });
  if (!("Notification" in window)) {
    setButton("通知非対応", true);
    return;
  }
  if (isAppleMobile() && !isStandalone()) setButton("通知の設定");

  window.OneSignalDeferred = window.OneSignalDeferred || [];
  window.OneSignalDeferred.push(async (oneSignalSdk) => {
    try {
      const workerUrl = new URL("./onesignal/OneSignalSDKWorker.js", location.href);
      const workerScope = new URL("./onesignal/", location.href).pathname;
      await oneSignalSdk.init({ appId: ONESIGNAL_APP_ID, serviceWorkerPath: workerUrl.pathname, serviceWorkerParam: { scope: workerScope } });
      sdk = oneSignalSdk;
      await refreshButton();
      onAuthStateChanged(auth, (user) => {
        stopProfileListener?.(); notificationsEnabled = true;
        if (user) stopProfileListener = onSnapshot(doc(db, "profiles", user.uid), (snapshot) => { notificationsEnabled = snapshot.data()?.notificationsEnabled !== false; refreshButton().catch(console.warn); });
        syncOneSignalUser(user).catch((error) => console.warn("OneSignal user sync failed", error));
      });

      // 通知の許可・解除や購読 ID の更新後にも、Firestore の端末登録を最新化する。
      oneSignalSdk.User.PushSubscription.addEventListener?.("change", () => {
        syncOneSignalUser(currentUser()).catch((error) => console.warn("OneSignal subscription sync failed", error));
      });
    } catch (error) {
      console.warn("OneSignal initialization failed", error);
      showToast("通知サービスを初期化できませんでした。ページを再読み込みしてください。");
    }
  });
}
