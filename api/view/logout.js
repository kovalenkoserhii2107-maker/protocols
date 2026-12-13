export default function (req, res) {
  res.setHeader("Set-Cookie", "kp_view=; Path=/api/view; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
  res.redirect(302, "/app/");
}
