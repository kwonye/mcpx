import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/base.css";
import "./views/views.css";
import "./styles/macos-dashboard.css";
import { App, isPopoverWindow } from "./App";
import { DESKTOP_PRODUCT_NAME } from "../shared/build-constants";

const root = document.getElementById("root");

function bootstrap(): void {
  if (!root) return;
  document.title = DESKTOP_PRODUCT_NAME;
  document.documentElement.dataset.platform = window.mcpx?.platform ?? "linux";
  document.documentElement.dataset.windowKind = isPopoverWindow() ? "popover" : "dashboard";

  root.innerHTML = "";
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}

bootstrap();
