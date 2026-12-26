import type { SidebarsConfig } from "@docusaurus/plugin-content-docs";
const sidebars: SidebarsConfig = {
  guides: [
    "index",
    {
      type: "category",
      label: "Installation",
      items: [
        "install/requirements",
        "install/installation",
        "install/setup",
        "install/remote",
        "install/mobile",
        "install/backups",
      ],
    },
    {
      type: "category",
      label: "Usage",
      items: [
        "usage/importing",
        "usage/exporting",
        "usage/recording",
        "usage/activities",
        "usage/social",
        "usage/strava",
      ],
    },
    {
      type: "link",
      label: "Developer documentation",
      href: "https://developers.kondis.org/",
    },
  ],
};
export default sidebars;
