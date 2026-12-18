// rex-history: the Rex history tab (Cmd-Shift-A). A fast terminal view of AgentsView's archive of
// every Claude Code and Codex session (https://www.agentsview.io). It draws text, not a web page,
// so scrolling and typing stay instant. Data comes from the `agentsview` command's JSON output,
// run in background threads; the UI never waits on it.
//
// Sessions: j/k or arrows move, Enter opens, / searches (names filter as you type, Enter searches
// every message), o opens the session in the AgentsView web UI, r reloads, Esc clears.
// Transcript: j/k, space/b or PgDn/PgUp, g/G top and end, o web UI, Esc or q goes back.
// Ctrl-C quits (Cmd-Shift-A opens it again).

use std::{
    env,
    path::PathBuf,
    process::Command,
    sync::mpsc::{self, Receiver, Sender},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use ratatui::{
    crossterm::event::{self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers},
    layout::{Constraint, Layout},
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::Paragraph,
    DefaultTerminal, Frame,
};
use serde::Deserialize;
use unicode_width::UnicodeWidthChar;

const PAGE: i64 = 200; // transcript messages per request
const MAX_MSG_LINES: usize = 300; // longer messages are cut, with a note
const RELOAD_EVERY: Duration = Duration::from_secs(60);

// ---------- data from agentsview ----------

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
struct Session {
    id: String,
    project: String,
    agent: String,
    display_name: Option<String>,
    first_message: Option<String>,
    started_at: Option<String>,
    ended_at: Option<String>,
    message_count: i64,
    web_url: String,
}

impl Session {
    fn title(&self) -> String {
        let t = self.display_name.clone().filter(|s| !s.is_empty())
            .or_else(|| self.first_message.clone())
            .unwrap_or_else(|| self.id.clone());
        one_line(&t)
    }
    fn when(&self) -> Option<i64> {
        self.ended_at.as_deref().or(self.started_at.as_deref()).and_then(parse_time)
    }
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
struct Match {
    session_id: String,
    project: String,
    display_name: Option<String>,
    ordinal: i64,
    timestamp: Option<String>,
    snippet: String,
    web_url: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
struct Msg {
    ordinal: i64,
    role: String,
    content: String,
    timestamp: Option<String>,
    is_system: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct SessionList { sessions: Vec<Session>, total: i64 }
#[derive(Deserialize, Default)]
#[serde(default)]
struct SearchResult { matches: Vec<Match> }
#[derive(Deserialize, Default)]
#[serde(default)]
struct MsgPage { messages: Vec<Msg> }

fn find_bin(name: &str) -> Option<PathBuf> {
    let home = env::var("HOME").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = env::var("PATH").unwrap_or_default().split(':').filter(|d| !d.is_empty()).map(PathBuf::from).collect();
    dirs.extend([format!("{home}/.local/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()].map(PathBuf::from));
    dirs.into_iter().map(|d| d.join(name)).find(|p| p.is_file())
}

// Runs one agentsview command with usage reporting forced off, and parses its JSON.
fn run<T: for<'de> Deserialize<'de>>(bin: &PathBuf, args: &[String]) -> Result<T, String> {
    let out = Command::new(bin).args(args).arg("--json")
        .env("AGENTSVIEW_TELEMETRY_ENABLED", "0").env("DO_NOT_TRACK", "1")
        .output().map_err(|e| format!("agentsview: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("agentsview failed").to_string());
    }
    serde_json::from_slice(&out.stdout).map_err(|e| format!("agentsview output: {e}"))
}

#[derive(Clone, Copy, PartialEq)]
enum Load { Fresh, Older, Newer }

enum Reply {
    List(Result<SessionList, String>),
    Search(u64, Result<SearchResult, String>),
    Msgs { gen: u64, load: Load, res: Result<MsgPage, String> },
}

fn spawn<F: FnOnce() -> Reply + Send + 'static>(tx: &Sender<Reply>, f: F) {
    let tx = tx.clone();
    thread::spawn(move || { let _ = tx.send(f()); });
}

// ---------- time ----------

// "2026-12-18T22:32:16.86Z" -> seconds since 1970 (UTC).
fn parse_time(s: &str) -> Option<i64> {
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?, n(14, 16)?, n(17, 19)?);
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(days * 86400 + h * 3600 + mi * 60 + se)
}

fn now() -> i64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }

fn age(t: Option<i64>) -> String {
    let Some(t) = t else { return "?".into() };
    let s = (now() - t).max(0);
    match s {
        0..=59 => "now".into(),
        60..=3599 => format!("{}m", s / 60),
        3600..=86399 => format!("{}h", s / 3600),
        86400..=2_591_999 => format!("{}d", s / 86400),
        _ => format!("{}mo", s / 2_592_000),
    }
}

// Local offset from UTC in seconds, read once from `date +%z` ("-0800").
fn local_offset() -> i64 {
    let out = Command::new("date").arg("+%z").output().ok();
    let z = out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    let (sign, rest) = match z.chars().next() { Some('-') => (-1, &z[1..]), Some('+') => (1, &z[1..]), _ => return 0 };
    let h: i64 = rest.get(0..2).and_then(|x| x.parse().ok()).unwrap_or(0);
    let m: i64 = rest.get(2..4).and_then(|x| x.parse().ok()).unwrap_or(0);
    sign * (h * 3600 + m * 60)
}

fn clock(t: Option<i64>, offset: i64) -> String {
    let Some(t) = t else { return String::new() };
    let t = t + offset;
    let days = t.div_euclid(86400);
    let secs = t.rem_euclid(86400);
    // civil_from_days
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    const MON: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    format!("{} {} {:02}:{:02}", MON[(m - 1) as usize], d, secs / 3600, secs % 3600 / 60)
}

// ---------- text ----------

fn one_line(s: &str) -> String {
    s.replace("\\n", " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn width_of(s: &str) -> usize { s.chars().map(|c| c.width().unwrap_or(0)).sum() }

// Cuts a string to a display width, adding … when it was longer.
fn fit(s: &str, w: usize) -> String {
    if width_of(s) <= w { return s.to_string(); }
    let mut out = String::new();
    let mut used = 0;
    for c in s.chars() {
        let cw = c.width().unwrap_or(0);
        if used + cw + 1 > w { break; }
        out.push(c);
        used += cw;
    }
    out.push('…');
    out
}

fn pad(s: &str, w: usize) -> String {
    let f = fit(s, w);
    let n = w.saturating_sub(width_of(&f));
    f + &" ".repeat(n)
}

// Word wrap to a display width; breaks inside a word only when it is longer than the line.
fn wrap(line: &str, w: usize) -> Vec<String> {
    let w = w.max(10);
    let mut out = Vec::new();
    let mut cur: Vec<char> = Vec::new();
    let mut cur_w = 0;
    for c in line.chars() {
        let c = if c == '\t' { ' ' } else { c };
        let cw = c.width().unwrap_or(0);
        if cur_w + cw > w {
            match cur.iter().rposition(|&x| x == ' ') {
                Some(i) if i > 0 => {
                    let rest: Vec<char> = cur.split_off(i + 1);
                    out.push(cur.iter().collect::<String>().trim_end().to_string());
                    cur = rest;
                }
                _ => out.push(std::mem::take(&mut cur).into_iter().collect()),
            }
            cur_w = cur.iter().map(|x| x.width().unwrap_or(0)).sum();
        }
        cur.push(c);
        cur_w += cw;
    }
    out.push(cur.into_iter().collect());
    out
}

// Splits a line into spans with each case-insensitive hit of `q` highlighted.
fn highlight(text: String, q: &str, base: Style) -> Line<'static> {
    if q.is_empty() { return Line::from(Span::styled(text, base)); }
    let lower = text.to_ascii_lowercase();
    let q = q.to_ascii_lowercase();
    let mut spans = Vec::new();
    let mut at = 0;
    while let Some(i) = lower[at..].find(&q) {
        let s = at + i;
        if s > at { spans.push(Span::styled(text[at..s].to_string(), base)); }
        spans.push(Span::styled(text[s..s + q.len()].to_string(), Style::default().fg(Color::Black).bg(Color::Yellow)));
        at = s + q.len();
    }
    if at < text.len() { spans.push(Span::styled(text[at..].to_string(), base)); }
    Line::from(spans)
}

// ---------- state ----------

#[derive(Clone, Copy, PartialEq)]
enum Mode { Sessions, Results, Transcript }

struct Transcript {
    id: String,
    title: String,
    web_url: String,
    back: Mode,
    msgs: Vec<Msg>,
    at_start: bool,
    at_end: bool,
    loading: bool,
    gen: u64,
    lines: Vec<Line<'static>>,
    starts: Vec<(i64, usize)>, // (ordinal, first line)
    built_width: u16,
    scroll: usize,
    height: usize,
    jump: Option<Jump>,
}

enum Jump { Ordinal(i64), Bottom, Keep(i64, usize) }

struct App {
    bin: PathBuf,
    tx: Sender<Reply>,
    offset: i64,
    mode: Mode,
    sessions: Vec<Session>,
    total: i64,
    shown: Vec<usize>,
    sel: usize,
    top: usize,
    loaded_at: Option<Instant>,
    list_loading: bool,
    prompt: Option<String>,
    query: String,
    matches: Vec<Match>,
    msel: usize,
    mtop: usize,
    search_gen: u64,
    searching: bool,
    t: Option<Transcript>,
    gen: u64,
    status: String,
    quit: bool,
}

impl App {
    fn reload(&mut self) {
        if self.list_loading { return; }
        self.list_loading = true;
        let bin = self.bin.clone();
        spawn(&self.tx, move || Reply::List(run(&bin, &["session".into(), "list".into(), "--limit".into(), "500".into()])));
    }

    fn refilter(&mut self) {
        let q = self.prompt.clone().unwrap_or_default().to_lowercase();
        self.shown = self.sessions.iter().enumerate()
            .filter(|(_, s)| q.is_empty() || format!("{} {} {}", s.title(), s.project, s.first_message.as_deref().unwrap_or("")).to_lowercase().contains(&q))
            .map(|(i, _)| i).collect();
        self.sel = self.sel.min(self.shown.len().saturating_sub(1));
    }

    fn search(&mut self, q: String) {
        self.search_gen += 1;
        self.searching = true;
        self.query = q.clone();
        self.matches.clear();
        self.msel = 0;
        self.mtop = 0;
        self.mode = Mode::Results;
        let (bin, gen) = (self.bin.clone(), self.search_gen);
        spawn(&self.tx, move || Reply::Search(gen, run(&bin, &["session".into(), "search".into(), q, "--limit".into(), "300".into()])));
    }

    fn open(&mut self, id: String, title: String, web_url: String, around: Option<i64>) {
        self.gen += 1;
        let back = self.mode;
        self.t = Some(Transcript {
            id: id.clone(), title, web_url, back, msgs: vec![], at_start: false, at_end: false, loading: true,
            gen: self.gen, lines: vec![], starts: vec![], built_width: 0, scroll: 0, height: 20,
            jump: Some(around.map(Jump::Ordinal).unwrap_or(Jump::Ordinal(0))),
        });
        self.mode = Mode::Transcript;
        let args = match around {
            Some(o) => vec!["--around".into(), o.to_string(), "--before".into(), "40".into(), "--after".into(), "160".into()],
            None => vec!["--from".into(), "0".into(), "--limit".into(), PAGE.to_string()],
        };
        self.fetch(id, args, Load::Fresh);
    }

    fn fetch(&mut self, id: String, extra: Vec<String>, load: Load) {
        let (bin, gen) = (self.bin.clone(), self.gen);
        if let Some(t) = self.t.as_mut() { t.loading = true; t.built_width = 0; }
        spawn(&self.tx, move || {
            let mut args = vec!["session".into(), "messages".into(), id];
            args.extend(extra);
            Reply::Msgs { gen, load, res: run(&bin, &args) }
        });
    }

    // Loads the next or previous page when the view nears either end of what is loaded.
    fn more(&mut self) {
        let Some(t) = self.t.as_ref() else { return };
        if t.loading || t.msgs.is_empty() { return; }
        let id = t.id.clone();
        if !t.at_end && t.scroll + t.height + 40 >= t.lines.len() {
            let from = t.msgs.last().unwrap().ordinal + 1;
            self.fetch(id, vec!["--from".into(), from.to_string(), "--limit".into(), PAGE.to_string()], Load::Newer);
        } else if !t.at_start && t.scroll < 20 {
            let from = t.msgs[0].ordinal - 1;
            if from < 0 { self.t.as_mut().unwrap().at_start = true; return; }
            self.fetch(id, vec!["--direction".into(), "desc".into(), "--from".into(), from.to_string(), "--limit".into(), PAGE.to_string()], Load::Older);
        }
    }

    fn jump_end(&mut self) {
        let Some(t) = self.t.as_mut() else { return };
        if t.at_end { t.jump = Some(Jump::Bottom); return; }
        self.gen += 1;
        t.gen = self.gen;
        t.jump = Some(Jump::Bottom);
        let id = t.id.clone();
        self.fetch(id, vec!["--direction".into(), "desc".into(), "--limit".into(), PAGE.to_string()], Load::Fresh);
        if let Some(t) = self.t.as_mut() { t.at_end = true; }
    }

    fn jump_start(&mut self) {
        let Some(t) = self.t.as_mut() else { return };
        if t.at_start { t.scroll = 0; return; }
        let id = t.id.clone();
        self.open_again(id, Jump::Ordinal(0));
    }

    fn open_again(&mut self, id: String, jump: Jump) {
        self.gen += 1;
        if let Some(t) = self.t.as_mut() { t.gen = self.gen; t.jump = Some(jump); }
        self.fetch(id, vec!["--from".into(), "0".into(), "--limit".into(), PAGE.to_string()], Load::Fresh);
    }

    fn handle(&mut self, r: Reply) {
        match r {
            Reply::List(res) => {
                self.list_loading = false;
                self.loaded_at = Some(Instant::now());
                match res {
                    Ok(l) => {
                        let keep = self.shown.get(self.sel).and_then(|&i| self.sessions.get(i)).map(|s| s.id.clone());
                        self.total = l.total;
                        self.sessions = l.sessions;
                        self.refilter();
                        if let Some(id) = keep {
                            if let Some(p) = self.shown.iter().position(|&i| self.sessions[i].id == id) { self.sel = p; }
                        }
                        self.status.clear();
                    }
                    Err(e) => self.status = e,
                }
            }
            Reply::Search(gen, res) => {
                if gen != self.search_gen { return; }
                self.searching = false;
                match res { Ok(r) => self.matches = r.matches, Err(e) => self.status = e }
            }
            Reply::Msgs { gen, load, res } => {
                let Some(t) = self.t.as_mut() else { return };
                if gen != t.gen { return; }
                t.loading = false;
                let mut page = match res { Ok(p) => p.messages, Err(e) => { self.status = e; return; } };
                page.sort_by_key(|m| m.ordinal);
                let full = page.len() as i64 >= PAGE;
                match load {
                    Load::Fresh => {
                        t.at_start = page.first().map_or(true, |m| m.ordinal == 0);
                        if !matches!(t.jump, Some(Jump::Bottom)) { t.at_end = page.is_empty() || (!full && page.first().map_or(true, |m| m.ordinal == 0)); }
                        t.msgs = page;
                        t.scroll = 0;
                    }
                    Load::Newer => {
                        let last = t.msgs.last().map_or(-1, |m| m.ordinal);
                        page.retain(|m| m.ordinal > last);
                        if !full { t.at_end = true; }
                        t.msgs.extend(page);
                    }
                    Load::Older => {
                        let first = t.msgs.first().map_or(i64::MAX, |m| m.ordinal);
                        page.retain(|m| m.ordinal < first);
                        if !full || page.first().map_or(true, |m| m.ordinal == 0) { t.at_start = true; }
                        let old_top = t.starts.first().map_or(0, |&(_, l)| l);
                        if t.jump.is_none() { t.jump = Some(Jump::Keep(first, t.scroll.saturating_sub(old_top))); }
                        page.extend(std::mem::take(&mut t.msgs));
                        t.msgs = page;
                    }
                }
                t.built_width = 0;
            }
        }
    }

    fn key(&mut self, mut k: KeyEvent) {
        // Some terminals report Shift+g as 'g' with Shift held rather than 'G'.
        if let KeyCode::Char(c) = k.code {
            if k.modifiers.contains(KeyModifiers::SHIFT) && c.is_ascii_lowercase() { k.code = KeyCode::Char(c.to_ascii_uppercase()); }
        }
        if k.modifiers.contains(KeyModifiers::CONTROL) && k.code == KeyCode::Char('c') { self.quit = true; return; }
        self.status.clear();
        if let Some(p) = self.prompt.as_mut() {
            match k.code {
                KeyCode::Esc => { self.prompt = None; self.refilter(); }
                KeyCode::Enter => {
                    let q = p.trim().to_string();
                    self.prompt = None;
                    self.refilter();
                    if !q.is_empty() { self.search(q); }
                }
                KeyCode::Backspace => { p.pop(); self.refilter(); }
                KeyCode::Down => { self.sel = (self.sel + 1).min(self.shown.len().saturating_sub(1)); }
                KeyCode::Up => { self.sel = self.sel.saturating_sub(1); }
                KeyCode::Char(c) => { p.push(c); self.sel = 0; self.refilter(); }
                _ => {}
            }
            return;
        }
        match self.mode {
            Mode::Sessions => self.key_list(k),
            Mode::Results => self.key_results(k),
            Mode::Transcript => self.key_transcript(k),
        }
    }

    fn key_list(&mut self, k: KeyEvent) {
        let n = self.shown.len();
        match k.code {
            KeyCode::Char('j') | KeyCode::Down => self.sel = (self.sel + 1).min(n.saturating_sub(1)),
            KeyCode::Char('k') | KeyCode::Up => self.sel = self.sel.saturating_sub(1),
            KeyCode::PageDown | KeyCode::Char(' ') => self.sel = (self.sel + 20).min(n.saturating_sub(1)),
            KeyCode::PageUp | KeyCode::Char('b') => self.sel = self.sel.saturating_sub(20),
            KeyCode::Char('g') | KeyCode::Home => self.sel = 0,
            KeyCode::Char('G') | KeyCode::End => self.sel = n.saturating_sub(1),
            KeyCode::Char('/') => { self.prompt = Some(String::new()); self.sel = 0; }
            KeyCode::Char('r') => self.reload(),
            KeyCode::Char('o') => if let Some(s) = self.cur_session() { open_web(&s.web_url) },
            KeyCode::Enter => if let Some(s) = self.cur_session() { self.open(s.id.clone(), s.title(), s.web_url.clone(), None) },
            KeyCode::Esc => { self.query.clear(); self.refilter(); }
            KeyCode::Tab => if !self.matches.is_empty() || self.searching { self.mode = Mode::Results },
            _ => {}
        }
    }

    fn cur_session(&self) -> Option<Session> { self.shown.get(self.sel).and_then(|&i| self.sessions.get(i)).cloned() }

    fn key_results(&mut self, k: KeyEvent) {
        let n = self.matches.len();
        match k.code {
            KeyCode::Char('j') | KeyCode::Down => self.msel = (self.msel + 1).min(n.saturating_sub(1)),
            KeyCode::Char('k') | KeyCode::Up => self.msel = self.msel.saturating_sub(1),
            KeyCode::PageDown | KeyCode::Char(' ') => self.msel = (self.msel + 20).min(n.saturating_sub(1)),
            KeyCode::PageUp | KeyCode::Char('b') => self.msel = self.msel.saturating_sub(20),
            KeyCode::Char('g') | KeyCode::Home => self.msel = 0,
            KeyCode::Char('G') | KeyCode::End => self.msel = n.saturating_sub(1),
            KeyCode::Char('/') => { self.mode = Mode::Sessions; self.prompt = Some(String::new()); }
            KeyCode::Char('o') => if let Some(m) = self.matches.get(self.msel) { open_web(&m.web_url) },
            KeyCode::Enter => if let Some(m) = self.matches.get(self.msel).cloned() {
                let title = one_line(m.display_name.as_deref().unwrap_or(&m.session_id));
                self.open(m.session_id, title, m.web_url, Some(m.ordinal));
            },
            KeyCode::Esc | KeyCode::Char('q') | KeyCode::Tab => self.mode = Mode::Sessions,
            _ => {}
        }
    }

    fn key_transcript(&mut self, k: KeyEvent) {
        let Some(t) = self.t.as_mut() else { self.mode = Mode::Sessions; return };
        let max = t.lines.len().saturating_sub(t.height);
        let page = t.height.saturating_sub(2).max(1);
        match k.code {
            KeyCode::Char('j') | KeyCode::Down => t.scroll = (t.scroll + 1).min(max),
            KeyCode::Char('k') | KeyCode::Up => t.scroll = t.scroll.saturating_sub(1),
            KeyCode::Char('d') => t.scroll = (t.scroll + page / 2).min(max),
            KeyCode::Char('u') => t.scroll = t.scroll.saturating_sub(page / 2),
            KeyCode::PageDown | KeyCode::Char(' ') => t.scroll = (t.scroll + page).min(max),
            KeyCode::PageUp | KeyCode::Char('b') => t.scroll = t.scroll.saturating_sub(page),
            KeyCode::Char('g') | KeyCode::Home => self.jump_start(),
            KeyCode::Char('G') | KeyCode::End => self.jump_end(),
            KeyCode::Char('o') => open_web(&t.web_url),
            KeyCode::Esc | KeyCode::Char('q') | KeyCode::Char('h') | KeyCode::Left => {
                self.mode = t.back;
                self.t = None;
                if self.mode == Mode::Sessions && self.loaded_at.map_or(true, |at| at.elapsed() > Duration::from_secs(10)) { self.reload(); }
            }
            _ => {}
        }
    }
}

fn open_web(url: &str) {
    if !url.is_empty() { let _ = Command::new("open").arg(url).spawn(); }
}

// ---------- drawing ----------

fn build_lines(t: &mut Transcript, width: u16, q: &str, offset: i64) {
    let w = width.saturating_sub(1) as usize;
    let mut lines: Vec<Line<'static>> = Vec::new();
    let mut starts = Vec::new();
    if !t.at_start && !t.msgs.is_empty() {
        lines.push(Line::from(Span::styled("  … earlier messages load as you scroll up", Style::default().fg(Color::DarkGray))));
    }
    for m in &t.msgs {
        starts.push((m.ordinal, lines.len()));
        let (who, color) = match (m.role.as_str(), m.is_system) {
            (_, true) => ("system", Color::DarkGray),
            ("user", _) => ("you", Color::Cyan),
            ("assistant", _) => ("agent", Color::Green),
            (r, _) => (r, Color::Magenta),
        };
        let head = format!("── {who} · {} · #{} ", clock(m.timestamp.as_deref().and_then(parse_time), offset), m.ordinal);
        let rule = "─".repeat(w.saturating_sub(width_of(&head)));
        lines.push(Line::from(vec![
            Span::styled(head, Style::default().fg(color).add_modifier(Modifier::BOLD)),
            Span::styled(rule, Style::default().fg(Color::DarkGray)),
        ]));
        let mut count = 0;
        let src: Vec<&str> = m.content.trim_end().lines().collect();
        'outer: for raw in &src {
            let raw = raw.replace('\r', "");
            let dim = m.is_system || raw.starts_with('[') || raw.starts_with("$ ");
            let base = if dim { Style::default().fg(Color::DarkGray) } else { Style::default() };
            for part in wrap(&raw, w) {
                if count >= MAX_MSG_LINES {
                    lines.push(Line::from(Span::styled(format!("  … message cut here; o opens it whole in the web UI"), Style::default().fg(Color::DarkGray))));
                    break 'outer;
                }
                lines.push(highlight(part, q, base));
                count += 1;
            }
        }
        lines.push(Line::default());
    }
    if t.loading { lines.push(Line::from(Span::styled("  loading…", Style::default().fg(Color::DarkGray)))); }
    else if t.at_end { lines.push(Line::from(Span::styled("  (end of session)", Style::default().fg(Color::DarkGray)))); }
    t.lines = lines;
    t.starts = starts;
    t.built_width = width;
    let line_of = |o: i64| t.starts.iter().find(|(x, _)| *x >= o).map(|&(_, l)| l);
    // A jump waits for its messages: applied on the first build after loading ends.
    let jump = if t.loading { None } else { t.jump.take() };
    match jump {
        Some(Jump::Ordinal(o)) => t.scroll = line_of(o).unwrap_or(0).saturating_sub(1),
        Some(Jump::Bottom) => t.scroll = t.lines.len().saturating_sub(t.height),
        Some(Jump::Keep(o, off)) => t.scroll = line_of(o).unwrap_or(0) + off,
        None => {}
    }
    t.scroll = t.scroll.min(t.lines.len().saturating_sub(t.height));
}

fn draw(f: &mut Frame, app: &mut App) {
    let [head, body, foot] = Layout::vertical([Constraint::Length(1), Constraint::Min(1), Constraint::Length(1)]).areas(f.area());
    let dim = Style::default().fg(Color::DarkGray);
    let w = body.width as usize;
    let h = body.height as usize;

    match app.mode {
        Mode::Transcript => {
            let q = app.query.clone();
            let offset = app.offset;
            let t = app.t.as_mut().unwrap();
            t.height = h;
            if t.built_width != body.width {
                build_lines(t, body.width, &q, offset);
            }
            let title = format!(" {} ", t.title);
            f.render_widget(Paragraph::new(Line::from(vec![
                Span::styled(fit(&title, w.saturating_sub(12)), Style::default().add_modifier(Modifier::BOLD)),
                Span::styled(format!(" {} msgs loaded", t.msgs.len()), dim),
            ])), head);
            let end = (t.scroll + h).min(t.lines.len());
            let visible: Vec<Line> = t.lines[t.scroll.min(end)..end].to_vec();
            f.render_widget(Paragraph::new(visible), body);
            f.render_widget(Paragraph::new(Span::styled(" j/k scroll · space/b page · g/G top/end · o web UI · Esc back", dim)), foot);
        }
        Mode::Sessions => {
            let filtering = app.prompt.is_some();
            let count = if filtering { format!("{} of {}", app.shown.len(), app.sessions.len()) } else { format!("{}", app.sessions.len()) };
            let mut spans = vec![Span::styled(" History ", Style::default().add_modifier(Modifier::BOLD)), Span::styled(format!("· {count} sessions"), dim)];
            if app.list_loading { spans.push(Span::styled(" · loading…", dim)); }
            if app.total > app.sessions.len() as i64 { spans.push(Span::styled(format!(" (newest {} of {})", app.sessions.len(), app.total), dim)); }
            f.render_widget(Paragraph::new(Line::from(spans)), head);

            if app.sel < app.top { app.top = app.sel; }
            if app.sel >= app.top + h { app.top = app.sel + 1 - h; }
            let tw = w.saturating_sub(4 + 1 + 6 + 2 + 16 + 1);
            let rows: Vec<Line> = app.shown.iter().enumerate().skip(app.top).take(h).map(|(i, &si)| {
                let s = &app.sessions[si];
                let sel = i == app.sel;
                let st = if sel { Style::default().bg(Color::DarkGray).fg(Color::White) } else { Style::default() };
                let ag = if s.agent == "claude" || s.agent.is_empty() { String::new() } else { format!("[{}] ", s.agent) };
                Line::from(vec![
                    Span::styled(format!("{:>4} ", age(s.when())), if sel { st } else { dim }),
                    Span::styled(format!("{:>6}  ", s.message_count), if sel { st } else { dim }),
                    Span::styled(pad(&s.project, 16) + " ", if sel { st } else { Style::default().fg(Color::Blue) }),
                    Span::styled(pad(&format!("{ag}{}", s.title()), tw), st),
                ])
            }).collect();
            if rows.is_empty() && !app.list_loading {
                f.render_widget(Paragraph::new(Span::styled("  no sessions match; Enter searches every message", dim)), body);
            } else {
                f.render_widget(Paragraph::new(rows), body);
            }
            let footer = if let Some(p) = &app.prompt {
                Line::from(vec![Span::styled(" / ", Style::default().fg(Color::Yellow)), Span::raw(p.clone()), Span::styled("▏", Style::default().fg(Color::Yellow)), Span::styled("   names filter as you type · Enter searches every message · Esc cancel", dim)])
            } else if !app.status.is_empty() {
                Line::from(Span::styled(format!(" {}", app.status), Style::default().fg(Color::Red)))
            } else {
                let tab = if app.matches.is_empty() { "" } else { " · Tab last search" };
                Line::from(Span::styled(format!(" Enter open · / search · o web UI · r reload{tab} · Ctrl-C quit"), dim))
            };
            f.render_widget(Paragraph::new(footer), foot);
        }
        Mode::Results => {
            let state = if app.searching { " · searching…".to_string() } else { format!(" · {} matches", app.matches.len()) };
            f.render_widget(Paragraph::new(Line::from(vec![
                Span::styled(" Search ", Style::default().add_modifier(Modifier::BOLD)),
                Span::styled(format!("\"{}\"", app.query), Style::default().fg(Color::Yellow)),
                Span::styled(state, dim),
            ])), head);
            if app.msel < app.mtop { app.mtop = app.msel; }
            if app.msel >= app.mtop + h { app.mtop = app.msel + 1 - h; }
            let nw = 28usize.min(w / 3);
            let sw = w.saturating_sub(5 + nw + 2);
            let q = app.query.clone();
            let rows: Vec<Line> = app.matches.iter().enumerate().skip(app.mtop).take(h).map(|(i, m)| {
                let sel = i == app.msel;
                let st = if sel { Style::default().bg(Color::DarkGray).fg(Color::White) } else { Style::default() };
                let name = one_line(m.display_name.as_deref().filter(|s| !s.is_empty()).unwrap_or(&m.project));
                let mut spans = vec![
                    Span::styled(format!("{:>4} ", age(m.timestamp.as_deref().and_then(parse_time))), if sel { st } else { dim }),
                    Span::styled(pad(&name, nw) + "  ", if sel { st } else { Style::default().fg(Color::Blue) }),
                ];
                spans.extend(highlight(fit(&one_line(&m.snippet), sw), &q, st).spans);
                Line::from(spans)
            }).collect();
            if rows.is_empty() && !app.searching {
                f.render_widget(Paragraph::new(Span::styled("  nothing found", dim)), body);
            } else {
                f.render_widget(Paragraph::new(rows), body);
            }
            let footer = if !app.status.is_empty() { Line::from(Span::styled(format!(" {}", app.status), Style::default().fg(Color::Red))) }
                else { Line::from(Span::styled(" Enter open at the match · / new search · o web UI · Esc sessions", dim)) };
            f.render_widget(Paragraph::new(footer), foot);
        }
    }
}

// ---------- main ----------

fn main() {
    let Some(bin) = find_bin("agentsview") else {
        eprintln!("agentsview isn't installed: uv tool install agentsview");
        std::process::exit(1);
    };
    if env::args().any(|a| a == "--check") {
        // Loads the session list once without the UI; used by verify.sh.
        match run::<SessionList>(&bin, &["session".into(), "list".into(), "--limit".into(), "5".into()]) {
            Ok(l) => { println!("ok: {} sessions", l.total); return; }
            Err(e) => { eprintln!("{e}"); std::process::exit(1); }
        }
    }
    let (tx, rx) = mpsc::channel();
    let mut app = App {
        bin, tx, offset: local_offset(), mode: Mode::Sessions, sessions: vec![], total: 0, shown: vec![], sel: 0, top: 0,
        loaded_at: None, list_loading: false, prompt: None, query: String::new(), matches: vec![], msel: 0, mtop: 0,
        search_gen: 0, searching: false, t: None, gen: 0, status: String::new(), quit: false,
    };
    app.reload();
    let mut terminal = ratatui::init();
    let res = run_ui(&mut terminal, &mut app, rx);
    ratatui::restore();
    if let Err(e) = res { eprintln!("{e}"); }
}

fn run_ui(terminal: &mut DefaultTerminal, app: &mut App, rx: Receiver<Reply>) -> std::io::Result<()> {
    let mut dirty = true;
    while !app.quit {
        while let Ok(r) = rx.try_recv() { app.handle(r); dirty = true; }
        if app.mode == Mode::Sessions && app.prompt.is_none() && app.loaded_at.map_or(false, |t| t.elapsed() > RELOAD_EVERY) {
            app.reload();
        }
        if dirty {
            terminal.draw(|f| draw(f, app))?;
            app.more();
            dirty = false;
        }
        if event::poll(Duration::from_millis(50))? {
            match event::read()? {
                Event::Key(k) if k.kind == KeyEventKind::Press => { app.key(k); dirty = true; }
                Event::Resize(..) => dirty = true,
                _ => {}
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_agentsview_times() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_time("2026-12-18T22:32:16.86Z"), Some(1797633136));
        assert_eq!(parse_time("bad"), None);
    }

    #[test]
    fn clock_round_trips() {
        assert_eq!(clock(parse_time("2026-03-01T09:05:00Z"), 0), "Mar 1 09:05");
        assert_eq!(clock(parse_time("2026-01-01T02:00:00Z"), -8 * 3600), "Dec 31 18:00");
    }

    #[test]
    fn wraps_on_spaces_and_breaks_long_words() {
        assert_eq!(wrap("aaaa bbbb cccc", 10), vec!["aaaa bbbb", "cccc"]);
        assert_eq!(wrap(&"x".repeat(25), 10), vec!["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
        assert_eq!(wrap("", 10), vec![""]);
    }

    #[test]
    fn fit_cuts_with_an_ellipsis() {
        assert_eq!(fit("hello world", 6), "hello…");
        assert_eq!(fit("hi", 6), "hi");
        assert_eq!(pad("hi", 4), "hi  ");
    }

    #[test]
    fn highlight_marks_every_hit_ignoring_case() {
        let l = highlight("Pad and pad".into(), "pad", Style::default());
        let hits: Vec<String> = l.spans.iter().filter(|s| s.style.bg == Some(Color::Yellow)).map(|s| s.content.to_string()).collect();
        assert_eq!(hits, vec!["Pad", "pad"]);
    }

    #[test]
    fn one_line_flattens_escaped_newlines() {
        assert_eq!(one_line("a\\nb\n  c"), "a b c");
    }
}
