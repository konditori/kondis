<script lang="ts">
  /* Draws nothing: hands what a menu's trigger puts on its button to a button outside the menu. */
  let {
    props,
    onprops,
  }: {
    props: Record<string, unknown>;
    onprops: (props: Record<string, unknown>) => void;
  } = $props();

  $effect.pre(() => onprops(props));
</script>
