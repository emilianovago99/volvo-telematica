import "@fontsource-variable/plus-jakarta-sans";
import { MotionConfig } from "motion/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

// reducedMotion="user": todas las animaciones de motion respetan "reducir movimiento" del sistema
// (las de transformación se omiten; las de opacidad se conservan).
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user" transition={{ type: "spring", stiffness: 380, damping: 34, mass: 0.8 }}>
      <App />
    </MotionConfig>
  </StrictMode>,
);
