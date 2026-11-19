import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { Platform } from "./Platform.js";
import "./styles.css";
import "./platform-look.css";
import "./world-template.css";

const rootElement = document.getElementById("root");

if (rootElement === null) {
  throw new Error("Animates root element is missing");
}

createRoot(rootElement).render(
  <StrictMode>
    <Platform />
  </StrictMode>,
);
