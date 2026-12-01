import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { Platform } from "./Platform.js";
import { installPressFeedback } from "./press-feedback.js";
import { startAnalytics } from "./analytics.js";
import "./styles.css";
import "./platform-look.css";
import "./world-template.css";
import "./plain-pages.css";

const rootElement = document.getElementById("root");

if (rootElement === null) {
  throw new Error("Animates root element is missing");
}

installPressFeedback();
startAnalytics();

createRoot(rootElement).render(
  <StrictMode>
    <Platform />
  </StrictMode>,
);
