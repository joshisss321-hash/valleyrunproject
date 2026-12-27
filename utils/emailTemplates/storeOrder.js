/* Valley Store ka order confirmation email.

   `medalOrder.js` ka bhai — wahi saadha dhaancha, par Valley Store
   ke apne rang (gehra jungle hara, bronze) aur variant ka naam
   (size / pack) dikhata hai, jo medal mein hota hi nahi tha.

   Daam, shipping, discount — sab order ke document se. Yahan koi
   hisaab dobara nahi hota; jo bika wahi likha jaata hai. */

const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN")}`;

const esc = (s) =>
  String(s || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

module.exports = ({ order, settings = {} }) => {
  const addr = order.address || {};
  const lines = [addr.line1, addr.line2, addr.landmark, addr.city, addr.state, addr.pincode]
    .filter(Boolean)
    .map(esc)
    .join(", ");

  const items = (order.items || [])
    .map(
      (i) => `
      <tr>
        <td style="padding:12px 0;border-bottom:1px solid #eee">
          ${i.image ? `<img src="${esc(i.image)}" width="54" height="54" alt=""
             style="border-radius:8px;object-fit:cover;vertical-align:middle;margin-right:12px">` : ""}
          <span style="vertical-align:middle">
            <strong>${esc(i.name)}</strong>${
              i.variant ? `<span style="color:#78716c"> · ${esc(i.variant)}</span>` : ""
            }<br>
            <span style="color:#888;font-size:13px">${i.qty} × ${money(i.unitPrice)}</span>
          </span>
        </td>
        <td style="padding:12px 0;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">
          <strong>${money(i.lineTotal)}</strong>
        </td>
      </tr>`
    )
    .join("");

  const storeName = esc(settings.storeName || "Valley Store");
  const tagline   = esc(settings.tagline || "The Himalayan Collection");

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif">
  <div style="max-width:600px;margin:30px auto;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.07)">

    <div style="background:#14312a;padding:30px 32px">
      <div style="color:#c9a227;font-size:11px;font-weight:bold;letter-spacing:2px;text-transform:uppercase">
        ${storeName} · ${tagline}
      </div>
      <h1 style="color:#fff;margin:10px 0 0;font-size:23px">Your order is confirmed</h1>
      <div style="color:rgba(255,255,255,.65);font-size:14px;margin-top:8px">
        Order <strong style="color:#fff">${esc(order.orderNo)}</strong>
      </div>
    </div>

    <div style="padding:28px 32px;color:#444;line-height:1.7;font-size:14px">
      <p style="margin:0 0 20px">Hello ${esc(order.name) || "there"}, thank you — we have your order.</p>

      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
        ${items}
        <tr>
          <td style="padding:12px 0;color:#777">Subtotal</td>
          <td style="padding:12px 0;text-align:right">${money(order.subtotal)}</td>
        </tr>
        ${
          order.bulkDiscount > 0
            ? `<tr>
                 <td style="padding:0 0 12px;color:#15803d">Collector&rsquo;s discount</td>
                 <td style="padding:0 0 12px;text-align:right;color:#15803d">
                   &minus;${money(order.bulkDiscount)}
                 </td>
               </tr>`
            : ""
        }
        ${
          order.discount > 0
            ? `<tr>
                 <td style="padding:0 0 12px;color:#15803d">
                   Discount${order.couponCode ? ` (${esc(order.couponCode)})` : ""}
                 </td>
                 <td style="padding:0 0 12px;text-align:right;color:#15803d">
                   −${money(order.discount)}
                 </td>
               </tr>`
            : ""
        }
        <tr>
          <td style="padding:0 0 12px;color:#777">Shipping</td>
          <td style="padding:0 0 12px;text-align:right">
            ${order.shipping > 0 ? money(order.shipping) : "Free"}
          </td>
        </tr>
        ${
          order.tax > 0
            ? `<tr>
                 <td style="padding:0 0 12px;color:#777">Tax</td>
                 <td style="padding:0 0 12px;text-align:right">${money(order.tax)}</td>
               </tr>`
            : ""
        }
        <tr>
          <td style="padding:14px 0 0;border-top:2px solid #14312a;font-size:16px"><strong>Total paid</strong></td>
          <td style="padding:14px 0 0;border-top:2px solid #14312a;text-align:right;font-size:16px">
            <strong>${money(order.total)}</strong>
          </td>
        </tr>
      </table>

      <div style="background:#faf9f7;border-radius:10px;padding:16px;margin-top:24px">
        <div style="font-size:11px;font-weight:bold;letter-spacing:1px;color:#999;text-transform:uppercase">
          Delivering to
        </div>
        <div style="margin-top:7px">
          <strong>${esc(order.name)}</strong><br>
          ${lines}<br>
          ${esc(order.phone)}
        </div>
      </div>

      ${
        settings.shippingPolicy
          ? `<p style="margin:22px 0 0;color:#666">${esc(settings.shippingPolicy)}</p>`
          : `<p style="margin:22px 0 0;color:#666">We will email your tracking number once your order is dispatched.</p>`
      }

      ${
        settings.supportEmail || settings.supportPhone
          ? `<p style="margin:16px 0 0;color:#888;font-size:13px">
               Questions? ${esc(settings.supportEmail || "")}${
               settings.supportEmail && settings.supportPhone ? " · " : ""
             }${esc(settings.supportPhone || "")}
             </p>`
          : ""
      }
    </div>

    <div style="background:#faf9f7;padding:18px 32px;border-top:1px solid #eee;color:#999;font-size:12px;text-align:center">
      <strong>Valley Run</strong> · <a href="https://www.valleyrun.in" style="color:#14312a;text-decoration:none">valleyrun.in</a>
    </div>
  </div>
</body></html>`;
};
