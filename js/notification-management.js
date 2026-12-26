// 管理者が全体通知と、各アカウントの通知設定を管理します。
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { collection, doc, onSnapshot, serverTimestamp, setDoc, updateDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { $, firebaseMessage, isAdmin, showToast } from "./util.js";
import { initTheme } from "./theme.js";
import { initAccountMenu } from "./account-menu.js?v=20260901-3";

const PRIMARY_ADMIN_UID = "ANIOWlijbUYy7mDaiRKW3DMlAX42";
const globalSwitch = $("#global-notifications-enabled");
const list = $("#notification-account-list");
const pendingAccounts = new Set();
let accountDocs = [];
let stopSettings = null;
let stopAccounts = null;
initTheme();
initAccountMenu();

function renderAccounts() {
  // サブ管理者も対象です。主管理者本人だけを除外します。
  const accounts = accountDocs.filter((entry) => entry.id !== PRIMARY_ADMIN_UID)
    .sort((a, b) => String(a.data().displayName || "").localeCompare(String(b.data().displayName || ""), "ja"));
  list.replaceChildren();
  if (!accounts.length) {
    const message = document.createElement("p");
    message.className = "empty-state";
    message.textContent = "対象のアカウントはありません。";
    list.append(message);
    return;
  }
  for (const entry of accounts) {
    const profile = entry.data();
    const name = String(profile.displayName || "ユーザー");
    const row = document.createElement("article");
    row.className = "managed-account";
    const identity = document.createElement("div");
    identity.className = "managed-account-identity";
    const label = document.createElement("strong");
    label.textContent = name;
    const uid = document.createElement("span");
    uid.textContent = entry.id;
    identity.append(label, uid);
    const toggle = document.createElement("label");
    toggle.className = "moderation-switch";
    const text = document.createElement("span");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = profile.notificationsEnabled !== false;
    input.disabled = pendingAccounts.has(entry.id);
    input.setAttribute("aria-label", `${name} の個別通知`);
    text.textContent = input.checked ? "ON" : "OFF";
    const slider = document.createElement("i");
    slider.setAttribute("aria-hidden", "true");
    input.addEventListener("change", async () => {
      const enabled = input.checked;
      pendingAccounts.add(entry.id);
      input.disabled = true;
      try {
        // BANや投稿制限など、他のフィールドは変更しません。
        await updateDoc(entry.ref, { notificationsEnabled: enabled });
        showToast(`${name}の通知を${enabled ? "オン" : "オフ"}にしました。`);
      } catch (error) { showToast(firebaseMessage(error)); }
      finally { pendingAccounts.delete(entry.id); renderAccounts(); }
    });
    toggle.append(text, input, slider);
    row.append(identity, toggle);
    list.append(row);
  }
}

onAuthStateChanged(auth, (user) => {
  stopSettings?.();
  stopAccounts?.();
  if (!isAdmin(user)) { location.replace("./index.html"); return; }
  stopSettings = onSnapshot(doc(db, "siteSettings", "notifications"), (snapshot) => {
    globalSwitch.checked = snapshot.data()?.notificationsEnabled !== false;
    globalSwitch.disabled = false;
  }, (error) => { globalSwitch.disabled = true; showToast(firebaseMessage(error)); });
  stopAccounts = onSnapshot(collection(db, "profiles"), (snapshot) => {
    accountDocs = snapshot.docs;
    renderAccounts();
  }, (error) => {
    list.replaceChildren();
    const message = document.createElement("p");
    message.className = "empty-state";
    message.textContent = firebaseMessage(error);
    list.append(message);
  });
});

globalSwitch.addEventListener("change", async () => {
  const enabled = globalSwitch.checked;
  globalSwitch.disabled = true;
  try {
    await setDoc(doc(db, "siteSettings", "notifications"), { notificationsEnabled: enabled, updatedAt: serverTimestamp() }, { merge: true });
    showToast(enabled ? "全体通知をオンにしました。" : "全体通知をオフにしました。");
  } catch (error) {
    globalSwitch.checked = !enabled;
    showToast(firebaseMessage(error));
  } finally { globalSwitch.disabled = false; }
});
