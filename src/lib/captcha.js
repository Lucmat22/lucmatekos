function createCaptcha(req) {
  const a = Math.floor(Math.random() * 8) + 2;
  const b = Math.floor(Math.random() * 8) + 2;
  req.session.captcha = {
    answer: String(a + b),
    expiresAt: Date.now() + 10 * 60 * 1000
  };
  return `${a} + ${b}`;
}

function verifyCaptcha(req, answer) {
  const captcha = req.session?.captcha;
  delete req.session.captcha;
  if (!captcha || captcha.expiresAt < Date.now()) return false;
  return String(answer || "").trim() === captcha.answer;
}

module.exports = { createCaptcha, verifyCaptcha };
