import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Router } from "wouter";
import App from "./App.js";
import { compassBase } from "./lib/module-path.js";
import "./index.css";
import "./filter-menu.css";
import { installFilterMenus } from "./lib/filter-menu.js";

const removeFilterMenus = installFilterMenus("compass");
if (import.meta.hot) import.meta.hot.dispose(removeFilterMenus);

if (compassBase) {
  const fontSheet = document.createElement("link");
  fontSheet.rel = "stylesheet";
  fontSheet.href = "/fonts/noto-serif-sc/index.css";
  document.head.append(fontSheet);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Router base={compassBase}>
      <App />
    </Router>
  </StrictMode>
);
