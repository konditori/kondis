<script lang="ts">
  import ThemePicker from "../../../../packages/theme/ThemePicker.svelte";
  import "../app.css";

  const github = "https://github.com/konditori/kondis";
  const docs = "https://docs.kondis.org";
  let { children } = $props();
</script>

<header class="site-header">
  <a class="brand" href="/" aria-label="Kondis home">
    <span class="brand-mark" aria-hidden="true">😰</span>
    <span>Kondis</span>
  </a>

  <nav aria-label="Main navigation">
    <a href={docs}>Docs</a>
    <a href={github}>GitHub</a>
    <ThemePicker />
  </nav>
</header>

{@render children()}

<footer class="site-footer">
  <a class="brand" href="/" aria-label="Kondis home">
    <span class="brand-mark" aria-hidden="true">😰</span>
    <span>Kondis</span>
  </a>
  <p>Open-source, self-hosted fitness tracking.</p>
  <ul>
    <li><a href={docs}>Docs</a></li>
    <li><a href="https://api.kondis.org">API</a></li>
    <li><a href="/cursed-knowledge">Cursed knowledge</a></li>
    <li><a href={github}>GitHub</a></li>
  </ul>
</footer>
