<script lang="ts">
  import CourseMap from "$lib/CourseMap.svelte";

  const github = "https://github.com/konditori/kondis";
  const docs = "https://docs.kondis.org";
  const install = `${docs}/install/installation`;

  const steps = [
    {
      title: "Install it on your server",
      body: "Kondis runs with Docker Compose on a Linux or macOS machine that stays on. A home server or a small VPS with an Intel or AMD processor is plenty.",
      link: install,
      linkText: "Installation guide",
    },
    {
      title: "Bring your old workouts",
      body: "Upload .fit, .gpx and .tcx files, or hand Kondis the archive from a Strava data export and get every activity in one go.",
      link: `${docs}/usage/importing`,
      linkText: "Importing activities",
    },
    {
      title: "Record with your phone",
      body: "The Android app records your route, pace and time and syncs the workout to your server. So does the iOS app, which you have to build yourself for now. Apple Watch support is planned.",
      link: `${docs}/usage/recording`,
      linkText: "Recording a workout",
    },
    {
      title: "Look back at your training",
      body: "Kondis keeps your best efforts for running and cycling, flags personal records for the year and all time, and finds earlier workouts on the same route so you can compare them.",
      link: `${docs}/usage/activities`,
      linkText: "Activities and analysis",
    },
    {
      title: "Let people follow along",
      body: "Followers can watch a live workout while it happens, which is reassuring on a long solo ride. Afterwards they can like it and leave a comment.",
      link: `${docs}/usage/social`,
      linkText: "Social features",
    },
  ];

  const status = [
    { name: "Web app", state: "Available" },
    { name: "Android recording", state: "Available" },
    { name: "File and Strava imports", state: "Available" },
    { name: "iOS recording", state: "Build it yourself" },
    { name: "Apple Watch", state: "Planned" },
  ];

  let active = $state<number | null>(null);
</script>

<svelte:head>
  <title>Kondis, a self-hosted fitness tracker</title>
  <meta
    name="description"
    content="Kondis is an open-source fitness tracker you run on your own server. Record workouts, import your Strava history and follow your progress."
  />
  <link rel="icon" href="/favicon.svg" />
</svelte:head>

<main>
  <section class="hero">
    <div class="hero-grid">
      <h1>Track your runs and rides on your own server.</h1>

      <aside class="definition" aria-label="What the name means">
        <p class="definition-word">
          <dfn lang="sv">kondis</dfn>
          <span class="definition-meta">noun, Nordic slang</span>
        </p>
        <ol>
          <li>
            Fitness, stamina. Short for <span lang="sv">kondition</span>.
            <span lang="sv">"Jag har dålig kondis"</span> means you're out of shape.
          </li>
          <li>
            A café that sells cakes and pastries. Short for
            <span lang="sv">konditori</span>, and a good place to end a long
            run.
          </li>
        </ol>
        <p class="definition-note">
          <span aria-hidden="true">😰</span>
          The emoji is what a workout well done looks like.
        </p>
      </aside>

      <p class="lede">
        Kondis records your workouts, imports the history you already have and
        shows how your training is going. It's free, open source and runs on a
        machine you control, so you decide who gets to see it.
      </p>
      <div class="actions hero-actions">
        <a class="button" href={install}>Read the installation guide</a>
        <a class="button button-quiet" href={github}>
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><path
              d="M12 2.5a9.5 9.5 0 0 0-3 18.51c.47.09.64-.2.64-.45v-1.67c-2.61.57-3.16-1.11-3.16-1.11-.43-1.08-1.04-1.37-1.04-1.37-.85-.58.06-.57.06-.57.94.07 1.44.97 1.44.97.84 1.43 2.19 1.02 2.73.78.08-.6.33-1.02.6-1.25-2.08-.23-4.27-1.03-4.27-4.64 0-1.03.37-1.87.97-2.53-.1-.24-.42-1.2.09-2.5 0 0 .79-.25 2.61.97A9.1 9.1 0 0 1 12 7.33c.8 0 1.61.1 2.36.32 1.81-1.22 2.6-.97 2.6-.97.52 1.3.2 2.26.1 2.5.6.66.96 1.5.96 2.53 0 3.62-2.2 4.4-4.28 4.63.34.29.64.82.64 1.65v2.42c0 .25.17.55.64.45A9.5 9.5 0 0 0 12 2.5Z"
              fill="currentColor"
            /></svg
          >
          GitHub
        </a>
      </div>
    </div>

    <div class="screens">
      <img
        class="screen-desktop"
        src="/kondis-dashboard-preview.png"
        alt="The Kondis home feed in a browser, showing a morning run and an evening ride with their routes on a map of Stockholm."
        width="1440"
        height="960"
      />
      <img
        class="screen-phone"
        src="/kondis-mobile-preview.png"
        alt="The same feed on a phone."
        width="390"
        height="844"
      />
    </div>
  </section>

  <section class="course" aria-labelledby="course-title">
    <div class="course-intro">
      <h2 id="course-title">From git clone to your first long run</h2>
      <p>
        This is the order most people go through when they set Kondis up. Each
        step links to the part of the docs that covers it.
      </p>
    </div>

    <div class="course-layout">
      <div class="course-map-wrap">
        <CourseMap {active} />
      </div>

      <ol class="steps">
        {#each steps as step, i (step.title)}
          <li
            onpointerenter={() => (active = i + 1)}
            onpointerleave={() => (active = null)}
            onfocusin={() => (active = i + 1)}
            onfocusout={() => (active = null)}
          >
            <span class="step-number" aria-hidden="true">{i + 1}</span>
            <div>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
              <a href={step.link}>{step.linkText}</a>
            </div>
          </li>
        {/each}
      </ol>
    </div>
  </section>

  <section class="own" aria-labelledby="own-title">
    <div class="own-copy">
      <h2 id="own-title">Forget about becoming a local legend</h2>
      <p>
        Your workouts stay on your server, and the only people who see them are
        the ones you invite. Kondis is free software under the AGPL-3.0 license.
        You don't sign up with us, and there's no company in the middle.
      </p>
      <p>
        Questions and bug reports go to
        <a href={github}>GitHub</a>. If you just want to talk training or
        self-hosting, there's a
        <a href="https://discord.gg/jKjtYVe9uZ">Discord server</a>
        and <a href="https://www.reddit.com/r/kondis/">r/kondis</a>.
      </p>
    </div>

    <div class="status">
      <h3>What works today</h3>
      <dl>
        {#each status as item (item.name)}
          <div>
            <dt>{item.name}</dt>
            <dd class:planned={item.state === "Planned"}>{item.state}</dd>
          </div>
        {/each}
      </dl>
      <p>
        Kondis changes quickly and things still break between versions. For now
        it suits people who are comfortable running Docker and reading a log
        file now and then.
      </p>
    </div>
  </section>

  <section id="get-started" class="get-started">
    <h2>Set up your own Kondis</h2>
    <p>
      The installation guide takes you from a clean machine to a running server.
    </p>
    <div class="actions">
      <a class="button" href={install}>Read the installation guide</a>
      <a class="button button-quiet" href={github}>View the code on GitHub</a>
    </div>
  </section>
</main>
