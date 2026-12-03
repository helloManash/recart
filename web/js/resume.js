// Checkout button on /cart/resume: rebuild that cart in this browser's store and open the normal
// checkout with the recommended points program selected and its amount applied.
// The values come from the page the server rendered from the stored session, not from the link.
import { api, saveCart } from "/js/store.js";

const data = JSON.parse(document.getElementById("resume-data").textContent);
const btn = document.getElementById("resume-checkout");
btn.disabled = false; // enabled only once this script (and the store it needs) has loaded
btn.addEventListener("click", async () => {
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Opening checkout…';
  try {
    if (data.customerId) localStorage.setItem("recart.customerId", data.customerId);
    saveCart(data.items.map((i) => ({ asin: i.asin, quantity: i.quantity })));
    const { purchaseId } = await api("/api/cart/checkout", { customerId: data.customerId, items: data.items });
    sessionStorage.setItem(`recart.resume.${purchaseId}`, JSON.stringify({ sessionId: data.sessionId, eventId: data.eventId }));
    location.href = `/store/spc.html?purchase=${encodeURIComponent(purchaseId)}&apply=${encodeURIComponent(data.program)}&pts=${encodeURIComponent(data.pointsYen)}`;
  } catch (error) {
    const box = document.getElementById("resume-err");
    box.textContent = error.message;
    box.hidden = false;
    btn.disabled = false;
    btn.textContent = "Checkout";
  }
});
