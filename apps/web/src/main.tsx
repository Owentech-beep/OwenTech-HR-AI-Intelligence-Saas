import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import "./index.css";
import { App } from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ThemeProvider } from "./theme/ThemeProvider";
import { applyTheme, readSavedTheme } from "./theme/theme";

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found");

// Before the first render, so a saved dark theme doesn't flash light.
applyTheme(readSavedTheme());

createRoot(root).render(
  <StrictMode>
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  </StrictMode>,
);
