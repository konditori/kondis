import { createDatabase } from 'src/db/database';
import { ConsoleLogger } from 'src/logger';
import { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { SessionRepository } from 'src/repositories/session.repository';
import { setupTokenBanner } from 'src/utils/setup-token-banner';

// Issues a fresh setup token while no account exists. workerd cannot run code at startup, so the
// workerd deployment runs this after its migrations to print the token where the operator finds it.
// Run it again to replace a token whose log is gone.
const main = async (): Promise<void> => {
  const logger = new ConsoleLogger('SetupToken');
  const env = new EnvConfigRepository().getEnv();
  const db = createDatabase(env.database);
  try {
    const setupToken = await new SessionRepository(db).rotateSetupTokenWhileSetupPending(env.setupToken);
    if (!setupToken) {
      logger.log('Initial setup is complete, so no setup token was issued');
    } else if (env.setupToken) {
      logger.log('Initial setup is pending. Use the setup token from KONDIS_SETUP_TOKEN');
    } else {
      logger.log(setupTokenBanner(setupToken));
    }
  } finally {
    await db.destroy();
  }
};

void main().catch((error: unknown) => {
  console.error('[setup-token] failed:', error);
  process.exitCode = 1;
});
