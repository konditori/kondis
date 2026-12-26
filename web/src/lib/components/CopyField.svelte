<script lang="ts">
  import { ClipboardText } from "kumo-svelte/components/clipboard-text";
  import { t } from "#lib/i18n.ts";

  /* A text to copy, with its button. */
  let { text }: { text: string } = $props();
</script>

<ClipboardText
  class="w-full"
  {text}
  tooltip={{
    text: t("copy_to_clipboard"),
    copiedText: t("copied_to_clipboard"),
  }}
  labels={{ copyAction: t("copy_to_clipboard") }}
/>
