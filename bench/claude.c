// Stands in for an idle Claude Code: a process named `claude`, with its session file, its screen and nothing to do.
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(int argc, char **argv) {
  char path[4096], cwd[4096];
  snprintf(path, sizeof path, "%s/sessions/%d.json", getenv("CLAUDE_CONFIG_DIR"), getpid());
  FILE *f = fopen(path, "w");
  fprintf(f, "{\"pid\":%d,\"sessionId\":\"%s\",\"cwd\":\"%s\",\"kind\":\"interactive\",\"status\":\"idle\"}", getpid(), argv[1], getcwd(cwd, sizeof cwd));
  fclose(f);
  printf("\033]2;%s\007\033]7501;state=idle:app=claude-code\033\\", argv[2]);
  FILE *s = fopen(argv[3], "r");
  for (int c; s && (c = getc(s)) != EOF; ) { if (c == '\n') putchar('\r'); putchar(c); }
  fflush(stdout);
  for (;;) pause();
}
