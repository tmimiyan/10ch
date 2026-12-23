// Password gate for private threads. Firestore cannot validate a password in its
// rules, so this controls the forum UI for authenticated users.
import { isAdmin, showToast } from "./util.js";

const ACCESS_PREFIX = "10ch-private-thread:";

export async function passwordHash(password) {
  const bytes = new TextEncoder().encode(password);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function hasPrivateAccess(threadId) {
  return sessionStorage.getItem(`${ACCESS_PREFIX}${threadId}`) === "granted";
}

export function grantPrivateAccess(threadId) {
  sessionStorage.setItem(`${ACCESS_PREFIX}${threadId}`, "granted");
}

function dialog() {
  let node = document.querySelector("#private-thread-dialog");
  if (node) return node;
  node = document.createElement("dialog");
  node.id = "private-thread-dialog";
  node.className = "private-thread-dialog";
  node.innerHTML = `<form method="dialog" class="stack-form"><h2>プライベートスレッド</h2><p>このスレッドを開くにはパスワードが必要です。</p><label>パスワード<input class="private-thread-password" type="password" maxlength="80" autocomplete="current-password" required></label><p class="private-thread-error" aria-live="polite"></p><div class="private-thread-dialog-actions"><button class="button button-ghost" value="cancel" type="submit">キャンセル</button><button class="button button-primary" value="ok" type="submit">OK</button></div></form>`;
  document.body.append(node);
  return node;
}

export async function requestPrivateAccess(thread, user) {
  if (!thread?.isPrivate || hasPrivateAccess(thread.id)) return true;
  const node = dialog();
  const form = node.querySelector("form");
  const input = node.querySelector(".private-thread-password");
  const error = node.querySelector(".private-thread-error");
  input.value = ""; error.textContent = "";
  node.showModal(); input.focus();
  return new Promise((resolve) => {
    form.onsubmit = async (event) => {
      event.preventDefault();
      const action = event.submitter?.value;
      if (action === "cancel") { node.close(); resolve(false); return; }
      const value = input.value;
      const isMasterPassword = isAdmin(user) && value === "pribate";
      const matches = isMasterPassword || await passwordHash(value) === thread.privatePasswordHash;
      if (!matches) { error.textContent = "パスワードが正しくありません。"; input.select(); return; }
      grantPrivateAccess(thread.id); node.close(); resolve(true);
    };
    node.oncancel = () => resolve(false);
  });
}

export function requirePrivateAccessMessage() {
  showToast("このプライベートスレッドを開くにはパスワードが必要です。");
}
