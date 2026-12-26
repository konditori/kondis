import { docsSite } from "../../packages/theme/docusaurus";

export default docsSite(
  "developers.kondis.org",
  {
    title: "Kondis Developers",
    tagline: "Build with and contribute to Kondis",
  },
  [
    {
      href: "https://docs.kondis.org/",
      label: "Docs",
      position: "right",
      target: "_self",
    },
    {
      to: "/",
      label: "Developers",
      position: "right",
      activeBaseRegex: ".*",
    },
  ],
);
