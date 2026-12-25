import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
  // A tapped notification opens its screen in the page that's already open.
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (typeof e.data?.open === "string" && e.data.open.startsWith("#/")) location.hash = e.data.open;
  });
}
