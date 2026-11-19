import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import { kiroweenScript } from "./src/kiroween-default.js";

/** Writes the Kiroween start-up script into index.html from the one default in kiroween-default.ts. */
function kiroween(): Plugin {
  return {
    name: "animates-kiroween",
    transformIndexHtml(html) {
      return html.replace("<script>/* kiroween */</script>", `<script>${kiroweenScript()}</script>`);
    },
  };
}

export default defineConfig({
  plugins: [react(), kiroween()],
});
