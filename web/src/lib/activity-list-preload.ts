import { MediaQuery } from "svelte/reactivity";

// The server cannot know, so it renders the page for a device with a mouse.
const noHover = new MediaQuery("(hover: none)", false);

/**
 * When the links in a list of activities preload their data. The app does it
 * when the pointer rests on a link, and scrolling a list moves each row under a
 * resting pointer, so every one of them would load its whole activity. In a
 * list that waits for the press. A finger also presses to scroll, so without a
 * mouse an activity loads once it is opened.
 */
export const activityListPreload = () => (noHover.current ? "false" : "tap");
