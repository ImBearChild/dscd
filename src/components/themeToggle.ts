import van from "vanjs-core";
import { theme } from "../state";

const { button } = van.tags;

export function ThemeToggle() {
  return button(
    {
      class: "btn btn-sm theme-toggle",
      onclick: () => {
        theme.val = theme.val === "dark" ? "light" : "dark";
      },
      title: "Toggle theme",
    },
    () => (theme.val === "dark" ? "Light" : "Dark")
  );
}
