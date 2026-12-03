// Full enrollment journey for a points program, as a step-by-step sheet over the points page:
//   1 Card      confirm the eligible card and its billing postcode
//   2 Sign in   the partner's sign-in page (demo: any ID works, nothing is sent anywhere)
//   3 Allow     what Amazon will use, use-by-default, the promotional opt-in, the terms
//   4 Done      the account is linked; balance counts up
// It calls the same /api/accounts/enroll as before, so consent and the database update the same way.
import { api, yen, escapeHtml } from "/js/store.js";

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, calm ? 0 : ms));
const STEPS = ["Card", "Sign in", "Allow", "Done"];
const OPT_INS = ["email", "sms", "voiceCalls", "alexaNotifications"];

export function openWizard({ eligible: e, me, consent, onDone }) {
  const name = e.programName.en;
  const color = e.color;
  const state = { step: 0, postcode: "", partnerId: "", applyByDefault: true, promotions: false, terms: false, result: null };
  const already = OPT_INS.every((k) => consent.marketingContact && consent[k]);

  const root = document.createElement("div");
  root.className = "wiz-backdrop";
  root.innerHTML = `<div class="wiz" role="dialog" aria-modal="true" aria-label="Enroll ${escapeHtml(name)}">
    <div class="wiz-top"><b>Link ${escapeHtml(name)}</b><button class="wiz-x" aria-label="Close">×</button></div>
    <ol class="wiz-steps">${STEPS.map((s, i) => `<li data-s="${i}"><span>${i + 1}</span>${s}</li>`).join("")}</ol>
    <div class="wiz-bar"><i></i></div>
    <div class="wiz-body"></div>
  </div>`;
  document.body.append(root);
  document.body.classList.add("wiz-open");
  const body = root.querySelector(".wiz-body");
  const close = () => {
    root.classList.add("closing");
    setTimeout(() => { root.remove(); document.body.classList.remove("wiz-open"); }, calm ? 0 : 200);
  };
  root.querySelector(".wiz-x").onclick = close;
  root.addEventListener("click", (ev) => { if (ev.target === root && state.step < 3) close(); });

  const card = `<div class="wiz-card" style="--c:${color}"><span class="wc-brand">${escapeHtml(name)}</span><span class="wc-chip"></span><span class="wc-num">•••• •••• •••• ${escapeHtml(e.cardTail)}</span><span class="wc-name">${escapeHtml(me.name.toUpperCase())}</span></div>`;

  const views = [
    () => `${card}
      <h3>Pay with ${escapeHtml(name)} on Amazon</h3>
      <ul class="wiz-perks"><li>1 point = ¥1 at checkout</li><li>Use some or all of your points on any order</li><li>Keep earning ${escapeHtml(name)} as usual</li></ul>
      <label class="wiz-field">Billing postcode for the card ending ${escapeHtml(e.cardTail)}
        <input name="postcode" inputmode="numeric" maxlength="8" placeholder="153-0064" autocomplete="postal-code" value="${escapeHtml(state.postcode)}"></label>
      <div class="wiz-err" hidden></div>
      <button class="az-btn" data-next>Continue</button>`,
    () => `<div class="partner" style="--c:${color}">
        <div class="partner-head"><span class="partner-logo">${escapeHtml(name.slice(0, 2))}</span><span>${escapeHtml(name)} ID</span><span class="lock">🔒</span></div>
        <p class="muted">Sign in to ${escapeHtml(name)} to link it to your Amazon account. <b>Demo:</b> any ID and password work. Nothing is sent anywhere.</p>
        <label class="wiz-field">${escapeHtml(name)} ID (email or phone)<input name="pid" autocomplete="off" value="${escapeHtml(state.partnerId || `${me.name.toLowerCase()}@example.com`)}"></label>
        <label class="wiz-field">Password<input name="pw" type="password" autocomplete="off" value="demo-pass"></label>
        <div class="wiz-err" hidden></div>
        <button class="partner-btn" data-next>Sign in</button>
      </div>`,
    () => `<div class="allow">
        <div class="allow-pair"><span class="az-mini">a</span><span class="link-dots"><i></i><i></i><i></i></span><span class="partner-logo" style="--c:${color}">${escapeHtml(name.slice(0, 2))}</span></div>
        <h3>Allow Amazon to use your ${escapeHtml(name)}</h3>
        <p class="muted">Amazon will be able to:</p>
        <ul class="wiz-perks"><li>See your ${escapeHtml(name)} balance</li><li>Use your points when you choose them at checkout</li><li>Show the card ending ${escapeHtml(e.cardTail)} as the linked account</li></ul>
        <label class="check"><input type="checkbox" name="def" ${state.applyByDefault ? "checked" : ""}> Use these points by default at checkout</label>
        ${already
          ? '<label class="check"><input type="checkbox" checked disabled> You are subscribed to promotional communications.</label>'
          : `<label class="check"><input type="checkbox" name="promo" ${state.promotions ? "checked" : ""}> I agree to receive promotional communications about my points, including reminders about unfinished orders, by email, SMS, phone and Alexa.</label>`}
        <label class="check"><input type="checkbox" name="terms" ${state.terms ? "checked" : ""}> I agree to the program terms and to sharing this card's details with ${escapeHtml(name)} to link my account.</label>
        <div class="wiz-err" hidden></div>
        <button class="az-btn" data-next>Agree and link</button>
      </div>`,
    () => {
      const a = state.result.enrolled.find((x) => x.program === e.program);
      return `<div class="done">
        <svg class="big-tick" viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M14 27l8 8 16-17"/></svg>
        <h3>${escapeHtml(name)} is linked</h3>
        <div class="done-bal"><span data-count="${a.balance}">0</span> points</div>
        <p class="muted">${yen(a.balance)} to spend at checkout${state.applyByDefault ? ", applied automatically" : ""}.</p>
        <div class="row-btns"><a class="az-btn white" href="/store/points.html" data-close>Your Points Accounts</a><a class="az-btn" href="/store/">Shop now</a></div>
      </div>`;
    },
  ];

  function show(step, dir = 1) {
    state.step = step;
    root.querySelectorAll(".wiz-steps li").forEach((li, i) => li.classList.toggle("on", i <= step));
    root.querySelector(".wiz-bar i").style.width = `${(step / (STEPS.length - 1)) * 100}%`;
    body.innerHTML = `<div class="wiz-pane ${dir > 0 ? "fwd" : "back"}">${views[step]()}</div>`;
    body.querySelector("input:not([type=checkbox])")?.focus({ preventScroll: true });
    if (step === 3) finish();
  }

  function error(msg) {
    const box = body.querySelector(".wiz-err");
    box.textContent = msg;
    box.hidden = false;
    const pane = body.querySelector(".wiz-pane");
    pane.classList.remove("shake");
    void pane.offsetWidth;
    pane.classList.add("shake");
  }

  async function busy(btn, label, fn) {
    const text = btn.textContent;
    btn.disabled = true;
    btn.classList.add("loading");
    btn.innerHTML = `<span class="spinner"></span> ${label}`;
    try {
      return await fn();
    } finally {
      btn.disabled = false;
      btn.classList.remove("loading");
      btn.textContent = text;
    }
  }

  body.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-next]");
    if (ev.target.closest("[data-close]")) { ev.preventDefault(); close(); onDone?.(state.result, true); return; }
    if (!btn) return;
    ev.preventDefault();
    if (state.step === 0) {
      state.postcode = body.querySelector('[name="postcode"]').value.trim();
      if (!/^\d{3}-?\d{4}$/.test(state.postcode)) return error("Enter the card's billing postcode (7 digits, e.g. 153-0064).");
      await busy(btn, "Checking card…", () => sleep(600));
      show(1);
    } else if (state.step === 1) {
      state.partnerId = body.querySelector('[name="pid"]').value.trim();
      if (!state.partnerId || !body.querySelector('[name="pw"]').value) return error(`Enter your ${name} ID and password.`);
      await busy(btn, `Signing in to ${name}…`, () => sleep(1100));
      show(2);
    } else if (state.step === 2) {
      state.applyByDefault = body.querySelector('[name="def"]').checked;
      state.promotions = Boolean(body.querySelector('[name="promo"]')?.checked);
      state.terms = body.querySelector('[name="terms"]').checked;
      if (!state.terms) return error("Accept the terms to link your account.");
      try {
        const { accounts } = await busy(btn, "Linking…", async () => {
          await sleep(800);
          return api("/api/accounts/enroll", {
            customerId: me.id,
            program: e.program,
            postcode: state.postcode,
            acceptTerms: true,
            applyByDefault: state.applyByDefault,
            optIns: Object.fromEntries(OPT_INS.map((k) => [k, state.promotions])),
          });
        });
        state.result = accounts;
        show(3);
      } catch (err) {
        error(err.message);
      }
    }
  });
  root.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && state.step < 3) close(); if (ev.key === "Enter" && ev.target.tagName === "INPUT" && ev.target.type !== "checkbox") body.querySelector("[data-next]")?.click(); });

  function finish() {
    onDone?.(state.result, false);
    const el = body.querySelector("[data-count]");
    const target = Number(el.dataset.count);
    if (calm) { el.textContent = target.toLocaleString("en-US"); return; }
    const t0 = performance.now();
    const tick = (t) => {
      const k = Math.min(1, (t - t0 - 400) / 1000);
      el.textContent = Math.round(target * (k <= 0 ? 0 : 1 - Math.pow(1 - k, 3))).toLocaleString("en-US");
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const burst = document.createElement("div");
    burst.className = "coin-burst big";
    burst.innerHTML = Array.from({ length: 18 }, (_, n) => `<i style="--a:${n * 20}deg;--d:${80 + (n % 4) * 20}px">pt</i>`).join("");
    body.querySelector(".big-tick").after(burst);
    setTimeout(() => burst.remove(), 1400);
  }

  show(0);
}
