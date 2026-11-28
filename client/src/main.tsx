import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Router } from "wouter";
import App from "./App.js";
import { compassBase } from "./lib/module-path.js";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Router base={compassBase}>
      <App />
    </Router>
  </StrictMode>
);
