// Small DOM helpers. User and agent text is only ever set with textContent, except agent
// Markdown, which goes through DOMPurify.

import DOMPurify from "dompurify";
import { marked } from "marked";
import { icon } from "./icons";

export function $<T extends HTMLElement = HTMLElement>(sel: string): T {
  const node = document.querySelector<T>(sel);
  if (!node) throw new Error("missing element " + sel);
  return node;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** Markdown from the agents, sanitized. */
export function setMarkdown(node: HTMLElement, markdown: string) {
  node.innerHTML = DOMPurify.sanitize(marked.parse(markdown, { async: false }));
}

/** Round icon badge, like the KPI icons of the reference design. */
export function badge(name: string, color = "", size = 16) {
  const b = el("span", "badge");
  if (color) b.style.setProperty("--c", color);
  b.append(icon(name, size));
  return b;
}

/** A value with a smaller unit after it. */
export function valueWithUnit(value: string, unit: string, className = "val") {
  const v = el("span", className, value);
  if (unit) v.append(el("small", "", " " + unit));
  return v;
}
