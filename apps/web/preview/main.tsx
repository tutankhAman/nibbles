/// <reference types="vite/client" />
import { createRoot } from "react-dom/client";
import { Preview } from "../src/preview";
import type { Sample } from "../src/sample";
import "./style.css";

declare const __NIBBLES_RECORDINGS__: readonly Sample[];

const root = document.getElementById("root");
if (!root) throw new Error("Missing preview root");
createRoot(root).render(<Preview samples={__NIBBLES_RECORDINGS__} />);
