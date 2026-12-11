import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Router } from "wouter";
import App from "./App.js";
import { compassBase } from "./lib/module-path.js";
import "./index.css";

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
