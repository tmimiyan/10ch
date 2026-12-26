// Administrator-only account role manager. Roles are stored in public profiles,
// while Firestore rules enforce that only the real administrator can change them.
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { collection, onSnapshot, updateDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { firebaseMessage, isAdmin, showToast } from "./util.js";

// The primary administrator is managed by its email rule and must not appear as a role target.
const PRIMARY_ADMIN_UID = "ANIOWlijbUYy7mDaiRKW3DMlAX42";

function renderAccounts(list, profiles) {
  list.replaceChildren();
  profiles = profiles.filter((snapshot) => snapshot.id !== PRIMARY_ADMIN_UID);
  if (!profiles.length) { const empty = document.createElement("p"); empty.className = "subadmin-empty"; empty.textContent = "登録済みアカウントはありません。"; list.append(empty); return; }
  profiles.sort((a, b) => String(a.data().displayName || "").localeCompare(String(b.data().displayName || ""), "ja"));
  profiles.forEach((snapshot) => {
    const profile = snapshot.data();
    const row = document.createElement("div"); row.className = "subadmin-account";
    const identity = document.createElement("div"); identity.className = "subadmin-identity";
    const name = document.createElement("strong"); name.textContent = profile.displayName || "ユーザー";
    const uid = document.createElement("span"); uid.textContent = snapshot.id;
    identity.append(name, uid);
    const label = document.createElement("label"); label.className = "subadmin-switch";
    const input = document.createElement("input"); input.type = "checkbox"; input.checked = profile.isSubAdmin === true; input.setAttribute("aria-label", `${profile.displayName || "ユーザー"} をサブ管理者に設定`);
    const slider = document.createElement("span"); slider.setAttribute("aria-hidden", "true"); label.append(input, slider);
    input.addEventListener("change", async () => {
      input.disabled = true;
      try { await updateDoc(snapshot.ref, { isSubAdmin: input.checked }); showToast(input.checked ? "サブ管理者に設定しました。" : "サブ管理者を解除しました。"); }
      catch (error) { input.checked = !input.checked; showToast(firebaseMessage(error)); }
      finally { input.disabled = false; }
    });
    row.append(identity, label); list.append(row);
  });
}

export function initSubAdminPage() {
  const list = document.querySelector("#subadmin-account-list");
  if (!list) return;
  let stopProfiles = null;
  onAuthStateChanged(auth, (user) => {
    stopProfiles?.(); stopProfiles = null;
    if (!isAdmin(user)) { location.replace("./index.html"); return; }
    stopProfiles = onSnapshot(collection(db, "profiles"), (snapshot) => renderAccounts(list, snapshot.docs), (error) => {
      list.replaceChildren();
      const message = document.createElement("p");
      message.className = "empty-state";
      message.textContent = firebaseMessage(error);
      list.append(message);
    });
  });
}
