// Outgoing email (password resets). Uses Resend's HTTP API when RESEND_API_KEY is set —
// it works from both Cloudflare Workers and Node. Without a key the message is printed
// to the server log so you can still test resets locally.
const TEXT = {
  en: { subject: 'Reset your family tree password', body: 'Someone asked to reset the password for your account. Open this link within one hour to choose a new password:\n\n{link}\n\nIf this was not you, ignore this email.' },
  bn: { subject: 'আপনার পারিবারিক বংশতালিকার পাসওয়ার্ড রিসেট করুন', body: 'আপনার অ্যাকাউন্টের পাসওয়ার্ড রিসেট করার অনুরোধ করা হয়েছে। নতুন পাসওয়ার্ড বেছে নিতে এক ঘণ্টার মধ্যে এই লিংকটি খুলুন:\n\n{link}\n\nআপনি অনুরোধ না করে থাকলে এই ইমেইলটি উপেক্ষা করুন।' },
  hi: { subject: 'अपने वंश-वृक्ष का पासवर्ड रीसेट करें', body: 'आपके खाते का पासवर्ड रीसेट करने का अनुरोध किया गया है। नया पासवर्ड चुनने के लिए एक घंटे के भीतर यह लिंक खोलें:\n\n{link}\n\nयदि यह अनुरोध आपने नहीं किया, तो इस ईमेल को अनदेखा करें।' },
  ur: { subject: 'اپنے شجرۂ نسب کا پاس ورڈ ری سیٹ کریں', body: 'آپ کے اکاؤنٹ کا پاس ورڈ ری سیٹ کرنے کی درخواست کی گئی ہے۔ نیا پاس ورڈ منتخب کرنے کے لیے ایک گھنٹے کے اندر یہ لنک کھولیں:\n\n{link}\n\nاگر یہ درخواست آپ نے نہیں کی تو اس ای میل کو نظرانداز کر دیں۔' },
};

export async function sendResetEmail(env, { to, lang, link }) {
  const t = TEXT[lang] || TEXT.en;
  const text = t.body.replace('{link}', link);
  if (env.RESEND_API_KEY && env.MAIL_FROM) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to, subject: t.subject, text }),
    });
    if (!r.ok) console.error('Email send failed', r.status, await r.text().catch(() => ''));
    return r.ok;
  }
  console.log(`[mail not configured] To: ${to}\nSubject: ${t.subject}\n\n${text}\n`);
  return false;
}
