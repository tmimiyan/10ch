// Shared client-side guard. Firestore rules enforce the same decision server-side.
import { signOut } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { showToast } from "./util.js";

export async function canCreatePost(user) {
  if (!user) return false;
  const profile = (await getDoc(doc(db, "profiles", user.uid))).data();
  if (profile?.isBanned === true) {
    showToast("このアカウントは利用停止中です。");
    await signOut(auth); location.replace("./login.html?reason=banned");
    return false;
  }
  if (profile?.postingRestricted === true) {
    showToast("このアカウントは現在投稿制限中です。");
    return false;
  }
  return true;
}
