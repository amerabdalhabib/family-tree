// Outgoing email (sign-up codes, password resets). The Worker builds the message and hands it to an
// n8n webhook, which sends it through SMTP with fallbacks (Oracle amerhabib -> Oracle creo -> Brevo).
//   N8N_MAIL_URL     e.g. https://n8n.creo.com.bd/webhook/family-tree/mail
//   N8N_MAIL_SECRET  shared secret, sent as the x-ft-key header (also accepted from the D1 settings table)
// Without a URL the message is printed to the server log, so local development still works.
const T = {
  en: {
    code_subject: 'Your family tree code: {code}',
    code_body: 'Hi {name},\n\nYour code is {code}. Enter it to finish creating your account. It expires in 15 minutes.\n\nIf you did not sign up, you can ignore this email.',
    reset_subject: 'Reset your family tree password',
    reset_body: 'Someone asked to reset the password for your account. Open this link within one hour to choose a new password:\n\n{link}\n\nIf this was not you, ignore this email.',
    reset_btn: 'Choose a new password',
  },
  bn: {
    code_subject: 'আপনার বংশতালিকার কোড: {code}',
    code_body: '{name}, আপনার কোড {code}। অ্যাকাউন্ট খোলা শেষ করতে কোডটি লিখুন। ১৫ মিনিটের মধ্যে মেয়াদ শেষ হবে।\n\nআপনি নিবন্ধন না করে থাকলে এই ইমেইলটি উপেক্ষা করুন।',
    reset_subject: 'আপনার বংশতালিকার পাসওয়ার্ড রিসেট করুন',
    reset_body: 'আপনার অ্যাকাউন্টের পাসওয়ার্ড রিসেট করার অনুরোধ করা হয়েছে। নতুন পাসওয়ার্ড বেছে নিতে এক ঘণ্টার মধ্যে এই লিংকটি খুলুন:\n\n{link}\n\nআপনি অনুরোধ না করে থাকলে এই ইমেইলটি উপেক্ষা করুন।',
    reset_btn: 'নতুন পাসওয়ার্ড বেছে নিন',
  },
  hi: {
    code_subject: 'आपके वंश-वृक्ष का कोड: {code}',
    code_body: 'नमस्ते {name},\n\nआपका कोड {code} है। खाता बनाना पूरा करने के लिए इसे दर्ज करें। यह 15 मिनट में समाप्त हो जाएगा।\n\nअगर आपने साइन अप नहीं किया, तो इस ईमेल को अनदेखा करें।',
    reset_subject: 'अपने वंश-वृक्ष का पासवर्ड रीसेट करें',
    reset_body: 'आपके खाते का पासवर्ड रीसेट करने का अनुरोध किया गया है। नया पासवर्ड चुनने के लिए एक घंटे के भीतर यह लिंक खोलें:\n\n{link}\n\nयदि यह अनुरोध आपने नहीं किया, तो इस ईमेल को अनदेखा करें।',
    reset_btn: 'नया पासवर्ड चुनें',
  },
  ur: {
    code_subject: 'آپ کے شجرۂ نسب کا کوڈ: {code}',
    code_body: '{name}، آپ کا کوڈ {code} ہے۔ اکاؤنٹ بنانا مکمل کرنے کے لیے اسے درج کریں۔ یہ 15 منٹ میں ختم ہو جائے گا۔\n\nاگر آپ نے سائن اپ نہیں کیا تو اس ای میل کو نظرانداز کر دیں۔',
    reset_subject: 'اپنے شجرۂ نسب کا پاس ورڈ ری سیٹ کریں',
    reset_body: 'آپ کے اکاؤنٹ کا پاس ورڈ ری سیٹ کرنے کی درخواست کی گئی ہے۔ نیا پاس ورڈ منتخب کرنے کے لیے ایک گھنٹے کے اندر یہ لنک کھولیں:\n\n{link}\n\nاگر یہ درخواست آپ نے نہیں کی تو اس ای میل کو نظرانداز کر دیں۔',
    reset_btn: 'نیا پاس ورڈ منتخب کریں',
  },
};
const RTL = new Set(['ur', 'ar']);
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => (v[k] ?? m));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

function html(lang, bodyText, { code, link, btn }) {
  const dir = RTL.has(lang) ? 'rtl' : 'ltr';
  const paras = esc(bodyText).split('\n\n').map(p => `<p style="margin:0 0 14px">${p.replace(/\n/g, '<br>')}</p>`).join('');
  const big = code ? `<p style="margin:6px 0 18px;font:600 34px/1 ui-monospace,Menlo,monospace;letter-spacing:10px;color:#1f4d3a">${esc(code)}</p>` : '';
  const button = link ? `<p style="margin:6px 0 18px"><a href="${esc(link)}" style="display:inline-block;background:#1f4d3a;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600">${esc(btn)}</a></p>` : '';
  return `<!doctype html><html lang="${lang}" dir="${dir}"><body style="margin:0;background:#f4f7f5;padding:24px 12px;font-family:-apple-system,'Segoe UI','Noto Sans Bengali','Noto Sans Devanagari',Helvetica,Arial,sans-serif;color:#16211b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #c9d6cf;border-radius:14px">
<tr><td style="padding:20px 28px 4px;font:600 14px -apple-system,Segoe UI,sans-serif;color:#1f4d3a">● family.amerhabib.com</td></tr>
<tr><td dir="${dir}" style="padding:10px 28px 18px;font-size:16px;line-height:1.6">${big}${paras}${button}</td></tr>
<tr><td style="padding:0 28px 20px;font-size:12px;color:#5b6b62">Created by <a href="https://amerhabib.com" style="color:#5b6b62">Amer Habib</a></td></tr>
</table></td></tr></table></body></html>`;
}

export function buildMail(kind, { lang = 'en', name = '', code = '', link = '' }) {
  const t = T[lang] || T.en;
  const L = T[lang] ? lang : 'en';
  if (kind === 'code') {
    const text = fill(t.code_body, { name, code });
    return { subject: fill(t.code_subject, { code }), text, html: html(L, text.replace(fill('{code}', { code }), code), { code }) };
  }
  const text = fill(t.reset_body, { link });
  return { subject: t.reset_subject, text, html: html(L, fill(t.reset_body, { link: '' }).replace(/\n\n\n\n/, '\n\n'), { link, btn: t.reset_btn }) };
}

// Returns { ok, via, error }.
export async function sendMail(env, secret, to, msg, kind) {
  if (!env.N8N_MAIL_URL) {
    console.log(`[mail not configured] To: ${to}\nSubject: ${msg.subject}\n\n${msg.text}\n`);
    return { ok: true, via: 'log' };
  }
  try {
    const r = await fetch(env.N8N_MAIL_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ft-key': secret || '' },
      body: JSON.stringify({ to, subject: msg.subject, html: msg.html, text: msg.text, kind }),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok && j.ok !== false ? { ok: true, via: j.via || 'n8n' } : { ok: false, error: j.error || 'n8n ' + r.status };
  } catch (e) {
    return { ok: false, error: String(e.message || e).slice(0, 200) };
  }
}
