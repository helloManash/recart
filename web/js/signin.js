// Two-step sign-in (email, then password), like Amazon's. The password goes only to /api/auth/login,
// which passes it to Cognito; nothing is kept in the browser except the HttpOnly cookies the server sets.
const $ = (id) => document.getElementById(id);
const next = new URLSearchParams(location.search).get("next") || "/store/";
const CUSTOMERS = { "hanako@example.com": "demo-hanako", "taro@example.com": "demo-taro", "recart.demo@gmail.com": "demo-taro", "priya@example.com": "demo-priya" };

// Still signed in from another tab or earlier today? Renew quietly and go on, without asking again.
fetch(`/api/auth/refresh?check=1&next=${encodeURIComponent(next)}`, { credentials: "same-origin" })
  .then((r) => (r.ok ? r.json() : null))
  .then((d) => { if (d?.ok) location.replace(d.next); })
  .catch(() => {});

function showError(msg) {
  const box = $("err");
  $("err-text").textContent = msg;
  box.classList.remove("show");
  void box.offsetWidth;
  box.classList.add("show");
}

$("step-email").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const email = $("email").value.trim();
  const bad = email.includes("@") ? !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) : !/^\+?[\d\s\-()]{10,18}$/.test(email);
  $("email-err").classList.toggle("show", bad);
  if (bad) return $("email").focus();
  $("err").classList.remove("show");
  $("who").textContent = email;
  $("step-email").hidden = true;
  $("step-password").hidden = false;
  $("password").focus();
});

$("change").addEventListener("click", () => {
  $("step-password").hidden = true;
  $("step-email").hidden = false;
  $("password").value = "";
  $("email").focus();
});

$("step-password").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const password = $("password").value;
  $("pw-err").classList.toggle("show", !password);
  if (!password) return $("password").focus();
  const btn = $("signin");
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Signing in…';
  try {
    const email = $("who").textContent;
    const r = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }), credentials: "same-origin" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || "Sign-in failed. Try again.");
    // Each test account is one demo customer, and its mobile number is the number ReCart calls.
    const who = (data.user?.email || "").toLowerCase();
    if (CUSTOMERS[who]) localStorage.setItem("recart.customerId", CUSTOMERS[who]);
    if (data.user?.phone) localStorage.setItem("recart.phone", data.user.phone);
    location.replace(next.startsWith("/") && !next.startsWith("//") ? next : "/store/");
  } catch (error) {
    $("password").value = "";
    showError(error.message);
    btn.disabled = false;
    btn.textContent = "Sign in";
    $("password").focus();
  }
});
