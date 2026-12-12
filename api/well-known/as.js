import { metadata } from "../../src/oauth.js";
import { baseUrl } from "../../src/runtime.js";
export default function (req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.json(metadata(baseUrl(req)).authorizationServer);
}
