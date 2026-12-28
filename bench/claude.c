// Stands in for Claude Code: a process named `claude`, with its session file and its screen.
// Idle it does nothing; given a transcript, it works: turns its spinner and title, prints and writes there as Claude does.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static void uuid(char *to) {
  sprintf(to, "%08x-%04x-4000-8000-%08x%04x", rand(), rand() & 0xffff, rand(), rand() & 0xffff);
}

// A record of the kinds and sizes of a real session: a thought or a tool call, its result, now and then a text.
static void record(const char *path, const char *id, int n, char *last) {
  static char text[9000]; char now[64], me[64]; time_t t = time(0);
  strftime(now, sizeof now, "%Y-%m-%dT%H:%M:%S.000Z", gmtime(&t));
  uuid(me);
  int size = (int[]){1800, 900, 8500, 700}[n % 4], result = n % 4 == 2;
  for (int i = 0; i < size; i++) text[i] = i % 7 == 6 ? ' ' : 'a' + (n + i) % 26;
  text[size] = 0;
  FILE *f = fopen(path, "a");
  fprintf(f, "{\"parentUuid\":\"%s\",\"isSidechain\":false,\"sessionId\":\"%s\",\"uuid\":\"%s\",\"timestamp\":\"%s\",\"type\":\"%s\",\"message\":{\"role\":\"%s\",\"id\":\"msg_%d\",\"type\":\"message\",\"content\":[",
          last, id, me, now, result ? "user" : "assistant", result ? "user" : "assistant", rand());
  static int tool;
  if (n % 4 == 0) fprintf(f, "{\"type\":\"text\",\"text\":\"%s\"}", text);
  else if (n % 4 == 1) fprintf(f, "{\"type\":\"tool_use\",\"id\":\"toolu_%d\",\"name\":\"Bash\",\"input\":{\"command\":\"%s\"}}", tool = rand(), text);
  else if (result) fprintf(f, "{\"type\":\"tool_result\",\"tool_use_id\":\"toolu_%d\",\"content\":\"%s\"}", tool, text);
  else fprintf(f, "{\"type\":\"thinking\",\"thinking\":\"%s\",\"signature\":\"x\"}", text);
  fprintf(f, "]}}\n");
  fclose(f);
  strcpy(last, me);
}

int main(int argc, char **argv) {
  char path[4096], cwd[4096], last[64] = "";
  const char *transcript = argc > 4 ? argv[4] : 0;
  if (argc > 5) strncpy(last, argv[5], 63);
  snprintf(path, sizeof path, "%s/sessions/%d.json", getenv("CLAUDE_CONFIG_DIR"), getpid());
  FILE *f = fopen(path, "w");
  fprintf(f, "{\"pid\":%d,\"sessionId\":\"%s\",\"cwd\":\"%s\",\"kind\":\"interactive\",\"status\":\"%s\"}", getpid(), argv[1], getcwd(cwd, sizeof cwd), transcript ? "busy" : "idle");
  fclose(f);
  printf("\033]2;%s\007\033]7501;state=%s:app=claude-code\033\\", argv[2], transcript ? "working" : "idle");
  FILE *s = fopen(argv[3], "r");
  for (int c; s && (c = getc(s)) != EOF; ) { if (c == '\n') putchar('\r'); putchar(c); }
  fflush(stdout);
  srand(getpid());
  const char *glyphs[] = {"·", "✢", "✳", "✶", "✻", "✽"}, *word = "Pondering…";
  for (int tick = rand() % 33; ; tick++) {
    if (!transcript) pause();
    // The spinner's line, a shimmer over its word, redrawn at once.
    printf("\033[?2026h\0337\033[6A\r\033[38;2;215;119;87m%s ", glyphs[tick % 6]);
    for (int i = 0, k = 0; word[i]; k++) {
      int n = (word[i] & 0xe0) == 0xe0 ? 3 : 1;
      printf("\033[38;2;%sm%.*s", k == tick % 12 ? "235;159;127" : "215;119;87", n, word + i);
      i += n;
    }
    printf("\033[39m (%ds · ↑ %d tokens)\033[K\0338\033[?2026l", tick / 10, tick * 9);
    if (tick % 10 == 0) printf("\033]2;%s %s\007", tick % 20 ? "⠂" : "⠐", argv[2]);
    // What was printed goes up into the history, as with new output.
    if (tick % 33 == 0) {
      printf("\033[?2026h\r");
      for (int i = 0; i < 8; i++) printf("● %d output of the command %d, a line like the others\033[K\r\n", tick, i);
      rewind(s);
      for (int c; (c = getc(s)) != EOF; ) { if (c == '\n') printf("\033[K\r"); putchar(c); }
      printf("\033[?2026l");
      record(transcript, argv[1], tick / 33, last);
    }
    fflush(stdout);
    usleep(100000);
  }
}
