import { docsSite } from "../../packages/theme/docusaurus";

export default docsSite(
  "docs.kondis.org",
  {
    title: "Kondis",
    tagline: "Self-hosted, open source fitness tracker",
  },
  [
    { to: "/", label: "Docs", position: "right", activeBaseRegex: ".*" },
    {
      href: "https://developers.kondis.org/",
      label: "Developers",
      position: "right",
      target: "_self",
    },
  ],
);
