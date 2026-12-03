// Your Account: shows the signed-in tester and lets them change the mobile number ReCart calls.
// The number is saved on the server (/api/account); calls use it, whatever the page sends.
import { mountHeader } from "/js/store.js";

const $ = (id) => document.getElementById(id);
await mountHeader();


const pretty = (p) => (p ? p.replace(/^\+91(\d{5})(\d{5})$/, "+91 $1 $2").replace(/^\+81(\d{2})(\d{4})(\d{4})$/, "+81 $1-$2-$3") : "Not added");

function show(a) {
  $("v-name").textContent = a.name || "";
  $("v-email").textContent = a.email || "";
  $("v-phone").textContent = pretty(a.phone);
  $("phone-edit").textContent = a.phone ? "Edit" : "Add";
  $("phone-note").textContent = !a.phone ? "Add a number so ReCart can call you about an unfinished order."
    : a.callsAllowed ? "✓ ReCart will call this number." : "Save this number here to let ReCart call it.";
  $("phone-note").className = a.callsAllowed ? "ok-text" : "muted";
  if (a.phone) localStorage.setItem("recart.phone", a.phone); // the demo panel shows the same number
}

async function call(method, body) {
  const r = await fetch("/api/account", { method, credentials: "same-origin", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
}

show(await call("GET"));

const form = $("phone-form");
const openEdit = (open) => {
  form.classList.toggle("hidden", !open);
  $("phone-edit").classList.toggle("hidden", open);
  $("phone-err").hidden = true;
  if (open) { $("phone-input").value = ""; $("phone-input").focus(); }
};
$("phone-edit").addEventListener("click", () => openEdit(true));
$("phone-cancel").addEventListener("click", () => openEdit(false));
form.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const btn = $("phone-save");
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Saving…';
  try {
    const a = await call("POST", { phone: $("phone-input").value });
    show(a);
    openEdit(false);
    $("saved-text").textContent = ` Mobile number updated to ${pretty(a.phone)}.`;
    $("saved").classList.remove("hidden");
    $("phone-row").classList.add("flash");
    setTimeout(() => $("phone-row").classList.remove("flash"), 1200);
  } catch (error) {
    $("phone-err").textContent = error.message;
    $("phone-err").hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = "Save changes";
  }
});
$("signout-2").addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => null);
  location.replace("/signin.html");
});
