import * as Micro from "effect/Micro";
import { runRequest } from "#lib/effect.ts";
import {
  jobControllerGetAllJobStatus,
  jobControllerGetJobHistory,
} from "@kondis/sdk/effect";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

const HISTORY_PAGE_SIZE = 75;

export const load: PageServerLoad = async ({ fetch, locals, parent, url }) => {
  // Wait for the admin layout to turn away anyone who isn't an admin.
  await parent();
  const requestedPage = Number(url.searchParams.get("jobsPage"));
  const page =
    Number.isInteger(requestedPage) && requestedPage > 1 ? requestedPage : 1;
  const offset = (page - 1) * HISTORY_PAGE_SIZE;
  const options = getServerSdkRequestOptions(locals.kondisFetch ?? fetch);
  const [queues, history] = await runRequest(
    Micro.all(
      [
        jobControllerGetAllJobStatus(options),
        jobControllerGetJobHistory(
          { limit: HISTORY_PAGE_SIZE, offset },
          options,
        ),
      ],
      { concurrency: 2 },
    ),
  );

  return { queues, history, historyOffset: offset };
};
