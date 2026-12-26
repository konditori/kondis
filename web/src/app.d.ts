declare global {
  namespace App {
    interface Platform {
      env: {
        KONDIS_DEMO_MODE?: string;
        KONDIS_API: {
          fetch(
            input: RequestInfo | URL,
            init?: RequestInit,
          ): Promise<Response>;
        };
      };
    }

    interface Locals {
      locale: "en" | "sv";
      /** Native runtime fetch captured before SvelteKit's development SSR wrapper. */
      kondisFetch: typeof fetch;
    }

    interface PageState {
      fromActivityList?: boolean;
      /** The addresses of the pictures the list had loaded for the activity. */
      loadedPictures?: string[];
    }
  }
}

export {};
