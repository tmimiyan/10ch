// Main administrator-only account moderation page.
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { collection, onSnapshot, updateDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { $, firebaseMessage, isAdmin, showToast } from "./util.js";
import { initTheme } from "./theme.js";
import { initAccountMenu } from "./account-menu.js?v=20260901-3";
import { initReportInbox } from "./reports.js?v=20260901-2";
import { initSubAdminManager } from "./subadmins.js?v=20260901-2";

const PRIMARY_ADMIN_UID = "ANIOWlijbUYy7mDaiRKW3DMlAX42";
const list = $("#managed-account-list");
initTheme(); initAccountMenu(); initReportInbox(); initSubAdminManager();

function switchControl(label, checked, onChange) {
  const wrap = document.createElement("label"); wrap.className = "moderation-switch";
  const text = document.createElement("span"); text.textContent = label;
  const input = document.createElement("input"); input.type = "checkbox"; input.checked = checked; input.setAttribute("aria-label", label);
  const slider = document.createElement("i"); slider.setAttribute("aria-hidden", "true");
  input.addEventListener("change", () => onChange(input)); wrap.append(text, input, slider); return wrap;
}
function renderAccounts(docs) {
  const accounts = docs.filter((item) => item.id !== PRIMARY_ADMIN_UID && item.data().isSubAdmin !== true).sort((a, b) => String(a.data().displayName || "").localeCompare(String(b.data().displayName || ""), "ja"));
  list.replaceChildren();
  if (!accounts.length) { list.innerHTML = '<p class="empty-state">管理対象のアカウントはありません。</p>'; return; }
  accounts.forEach((snapshot) => {
    const profile = snapshot.data(); const row = document.createElement("article"); row.className = "managed-account";
    const identity = document.createElement("div"); identity.className = "managed-account-identity";
    const name = document.createElement("strong"); name.textContent = profile.displayName || "ユーザー";
    const uid = document.createElement("span"); uid.textContent = snapshot.id; identity.append(name, uid);
    const controls = document.createElement("div"); controls.className = "managed-account-controls";
    const save = async (input, field) => { input.disabled = true; try { await updateDoc(snapshot.ref, { isBanned: field === "isBanned" ? input.checked : profile.isBanned === true, postingRestricted: field === "postingRestricted" ? input.checked : profile.postingRestricted === true, notificationsEnabled: field === "notificationsEnabled" ? input.checked : profile.notificationsEnabled !== false }); showToast(input.checked ? `${field === "isBanned" ? "BAN" : field === "postingRestricted" ? "投稿制限" : "通知"}を有効にしました。` : "設定を解除しました。"); } catch (error) { input.checked = !input.checked; showToast(firebaseMessage(error)); } finally { input.disabled = false; } };
    controls.append(switchControl("BAN", profile.isBanned === true, (input) => save(input, "isBanned")), switchControl("投稿制限", profile.postingRestricted === true, (input) => save(input, "postingRestricted")), switchControl("通知", profile.notificationsEnabled !== false, (input) => save(input, "notificationsEnabled")));
    row.append(identity, controls); list.append(row);
  });
}
onAuthStateChanged(auth, (user) => {
  if (!isAdmin(user)) { location.replace("./index.html"); return; }
  onSnapshot(collection(db, "profiles"), (snapshot) => renderAccounts(snapshot.docs), (error) => { list.innerHTML = `<p class="empty-state">${firebaseMessage(error)}</p>`; });
});
void import("./notifications-mobile.js?v=20260901-1").then(({ initNotifications }) => initNotifications(() => auth.currentUser)).catch(console.warn);
