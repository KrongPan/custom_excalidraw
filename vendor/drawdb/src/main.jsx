import ReactDOM from "react-dom/client";
import { LocaleProvider } from "@douyinfe/semi-ui";
import App from "./App.jsx";
import en_US from "@douyinfe/semi-ui/lib/es/locale/source/en_US";
import th_TH from "@douyinfe/semi-ui/lib/es/locale/source/th_TH";
import ExtensionsContext from "./context/ExtensionsContext";
import { hostedExtensions, initHostedTheme, isHosted } from "./host/hosted";
import "bootstrap-icons/font/bootstrap-icons.css";
import "@fortawesome/fontawesome-free/css/all.min.css";
import "./index.css";
import "./host/hostedCompact.css";
import "./i18n/i18n.js";

if (isHosted()) document.documentElement.classList.add("drawdb-hosted");
initHostedTheme();

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <LocaleProvider locale={isHosted() ? th_TH : en_US}>
    <ExtensionsContext.Provider value={hostedExtensions ?? {}}>
      <App />
    </ExtensionsContext.Provider>
  </LocaleProvider>,
);
