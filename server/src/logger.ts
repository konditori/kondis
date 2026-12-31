export type LogLevel = 'log' | 'error' | 'warn' | 'debug';

export type ConsoleLoggerOptions = {
  logLevels?: LogLevel[];
  context?: string;
};

export class ConsoleLogger {
  private readonly options: ConsoleLoggerOptions;

  constructor(options: string | ConsoleLoggerOptions = {}) {
    this.options = typeof options === 'string' ? { context: options } : options;
  }

  withContext(context: string): ConsoleLogger {
    return new ConsoleLogger({ ...this.options, context });
  }

  log(message: unknown, ...optionalParameters: unknown[]): void {
    this.write('log', console.log, message, optionalParameters);
  }

  error(message: unknown, ...optionalParameters: unknown[]): void {
    this.write('error', console.error, message, optionalParameters);
  }

  warn(message: unknown, ...optionalParameters: unknown[]): void {
    this.write('warn', console.warn, message, optionalParameters);
  }

  debug(message: unknown, ...optionalParameters: unknown[]): void {
    this.write('debug', console.debug, message, optionalParameters);
  }

  private write(
    level: LogLevel,
    output: (...values: unknown[]) => void,
    message: unknown,
    optionalParameters: unknown[],
  ): void {
    if (this.options.logLevels && !this.options.logLevels.includes(level)) {
      return;
    }
    const context = this.options.context ? ` [${this.options.context}]` : '';
    output(`[Kondis] ${new Date().toISOString()} ${level.toUpperCase()}${context}`, message, ...optionalParameters);
  }
}
