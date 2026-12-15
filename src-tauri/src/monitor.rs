//! 服务器监控：持久 exec 通道跑采集循环，按标记切块解析 /proc 数据
use serde::Serialize;
use std::collections::HashMap;
use std::time::Instant;

pub const MARKER: &str = "<<<LINUXSSH>>>";

/// 采集循环：每 2 秒输出一个标记块；兼容常见 Linux（BusyBox 下 ps 部分自动缺省）
/// 目录空间（du）较重，每 15 轮（约 30 秒）扫一次，D: 行随块输出
pub const MON_SCRIPT: &str = concat!(
    "i=0; while :; do echo '<<<LINUXSSH>>>'; ",
    "head -1 /proc/stat; ",
    "grep -E '^(MemTotal|MemFree|MemAvailable|Buffers|Cached|SwapTotal|SwapFree):' /proc/meminfo; ",
    "cat /proc/net/dev; ",
    "df -Pk / 2>/dev/null; ",
    "cat /proc/loadavg; ",
    "head -1 /proc/uptime; ",
    "grep -h PRETTY_NAME /etc/os-release 2>/dev/null; ",
    "echo \"K:$(uname -r)\"; echo \"H:$(hostname)\"; ",
    "echo \"I:$(hostname -I 2>/dev/null | cut -d' ' -f1)\"; ",
    "ps -eo pid,comm,pcpu,pmem --sort=-pcpu 2>/dev/null | head -9; ",
    "for p in $(ps -eo pid --sort=-pcpu 2>/dev/null | head -9 | tail -8); do ",
    "echo \"P:$p:$(sed 's/.*) //' /proc/$p/stat 2>/dev/null | awk '{print $12+$13}')\"; done; ",
    "i=$((i+1)); if [ $((i%15)) -eq 1 ]; then ",
    "{ for d in /*/; do case \"$d\" in /proc/|/sys/|/dev/|/run/) continue;; esac; ",
    "u=$(du -xsk \"$d\" 2>/dev/null | cut -f1); set -- $(df -Pk \"$d\" 2>/dev/null | tail -1); ",
    "printf 'D:%s\\t%s\\t%s\\t%s\\n' \"$d\" \"${u:-0}\" \"$4\" \"$2\"; done | head -12; } & ",
    "fi; ",
    "sleep 2; done"
);

#[derive(Debug, Clone, Serialize)]
pub struct ProcInfo {
    pub pid: u32,
    pub name: String,
    pub cpu: f64,
    pub mem: f64,
}

/// 根目录下顶层目录：自身占用 + 所在文件系统可用/总量
#[derive(Debug, Clone, Serialize)]
pub struct DirUsage {
    pub name: String,
    pub used: u64,
    pub avail: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonitorStats {
    pub cpu: f64,
    pub mem_used: u64,
    pub mem_total: u64,
    pub swap_used: u64,
    pub swap_total: u64,
    pub rx_rate: f64,
    pub tx_rate: f64,
    pub disk_used: u64,
    pub disk_total: u64,
    pub load1: f64,
    pub load5: f64,
    pub load15: f64,
    pub uptime: u64,
    pub os: String,
    pub kernel: String,
    pub hostname: String,
    pub ip: String,
    pub procs: Vec<ProcInfo>,
    pub dirs: Vec<DirUsage>,
}

#[derive(Default)]
pub struct MonState {
    buf: String,
    prev_cpu: Option<(u64, u64)>,        // (total, idle)
    prev_net: Option<(u64, u64, Instant)>, // (rx, tx, at)
    last_dirs: Vec<DirUsage>,            // 目录扫描间隔长，块间沿用上次结果
    prev_procs: HashMap<u32, (u64, Instant)>, // pid → (utime+stime ticks, at)，瞬时 CPU 差值
}

impl MonState {
    pub fn reset(&mut self) {
        self.buf.clear();
        self.prev_cpu = None;
        self.prev_net = None;
        self.last_dirs.clear();
        self.prev_procs.clear();
    }

    /// 喂入通道字节，返回本次解析出的完整采样
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<MonitorStats> {
        self.buf.push_str(&String::from_utf8_lossy(bytes));
        if self.buf.len() > 1024 * 1024 {
            self.buf.clear(); // 异常保护
        }
        let mut out = Vec::new();
        while let Some(pos) = self.buf.find(MARKER) {
            let block: String = self.buf.drain(..pos).collect();
            self.buf.drain(..MARKER.len());
            if !block.trim().is_empty() {
                if let Some(s) = self.parse_block(&block) {
                    out.push(s);
                }
            }
        }
        out
    }

    fn parse_block(&mut self, block: &str) -> Option<MonitorStats> {
        let mut cpu_now: Option<(u64, u64)> = None;
        let mut mem_total = 0u64;
        let mut mem_avail = 0u64;
        let mut mem_free = 0u64;
        let mut buffers = 0u64;
        let mut cached = 0u64;
        let mut rx = 0u64;
        let mut tx = 0u64;
        let mut disk_used = 0u64;
        let mut disk_total = 0u64;
        let mut load = (0.0, 0.0, 0.0);
        let mut uptime = 0u64;
        let mut os = String::new();
        let mut kernel = String::new();
        let mut hostname = String::new();
        let mut ip = String::new();
        let mut swap_total = 0u64;
        let mut swap_free = 0u64;
        let mut procs: Vec<ProcInfo> = Vec::new();
        let mut proc_ticks: HashMap<u32, u64> = HashMap::new();
        let mut dirs: Vec<DirUsage> = Vec::new();
        let mut have_cpu_line = false;

        for line in block.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            // 进程 CPU ticks 行：P:pid:utime+stime
            if let Some(rest) = line.strip_prefix("P:") {
                if let Some((pid, ticks)) = rest.split_once(':') {
                    if let (Ok(pid), Ok(ticks)) = (pid.parse::<u32>(), ticks.parse::<u64>()) {
                        proc_ticks.insert(pid, ticks);
                    }
                }
                continue;
            }
            // 目录空间行：D:/name/\tused_kb\tavail_kb\ttotal_kb
            if let Some(rest) = line.strip_prefix("D:") {
                let p: Vec<&str> = rest.split('\t').collect();
                if p.len() == 4 {
                    if let (Ok(u), Ok(a), Ok(t)) = (
                        p[1].parse::<u64>(),
                        p[2].parse::<u64>(),
                        p[3].parse::<u64>(),
                    ) {
                        dirs.push(DirUsage {
                            name: p[0].trim_end_matches('/').to_string(),
                            used: u * 1024,
                            avail: a * 1024,
                            total: t * 1024,
                        });
                    }
                }
                continue;
            }
            // 带标签的系统信息行
            if let Some(v) = line.strip_prefix("K:") {
                kernel = v.to_string();
                continue;
            }
            if let Some(v) = line.strip_prefix("H:") {
                hostname = v.to_string();
                continue;
            }
            if let Some(v) = line.strip_prefix("I:") {
                ip = v.to_string();
                continue;
            }
            // CPU 总计行
            if let Some(rest) = line.strip_prefix("cpu ") {
                let nums: Vec<u64> = rest
                    .split_whitespace()
                    .filter_map(|s| s.parse().ok())
                    .collect();
                if nums.len() >= 4 {
                    let total: u64 = nums.iter().take(8).sum();
                    let idle = nums[3] + nums.get(4).copied().unwrap_or(0);
                    cpu_now = Some((total, idle));
                    have_cpu_line = true;
                }
                continue;
            }
            // meminfo
            if let Some((key, val)) = line.split_once(':') {
                let key = key.trim();
                if matches!(key, "MemTotal" | "MemFree" | "MemAvailable" | "Buffers" | "Cached" | "SwapTotal" | "SwapFree") {
                    let kb: u64 = val
                        .split_whitespace()
                        .next()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0);
                    match key {
                        "MemTotal" => mem_total = kb * 1024,
                        "MemFree" => mem_free = kb * 1024,
                        "MemAvailable" => mem_avail = kb * 1024,
                        "Buffers" => buffers = kb * 1024,
                        "Cached" => cached = kb * 1024,
                        "SwapTotal" => swap_total = kb * 1024,
                        "SwapFree" => swap_free = kb * 1024,
                        _ => {}
                    }
                    continue;
                }
                // /proc/net/dev：iface: rx_bytes ... tx_bytes
                let iface = key;
                if !iface.contains(' ') && iface != "lo" {
                    let fields: Vec<u64> = val
                        .split_whitespace()
                        .filter_map(|s| s.parse().ok())
                        .collect();
                    if fields.len() >= 16 {
                        rx += fields[0];
                        tx += fields[8];
                    }
                }
                continue;
            }
            // PRETTY_NAME
            if let Some(rest) = line.strip_prefix("PRETTY_NAME=") {
                os = rest.trim_matches('"').to_string();
                continue;
            }
            let toks: Vec<&str> = line.split_whitespace().collect();
            // df 数据行：fs blocks used avail cap% mounted(=/)
            if toks.len() == 6 && toks[5] == "/" {
                disk_total = toks[1].parse::<u64>().unwrap_or(0) * 1024;
                disk_used = toks[2].parse::<u64>().unwrap_or(0) * 1024;
                continue;
            }
            // loadavg：0.52 0.58 0.59 1/234 5678
            if toks.len() == 5 && toks[3].contains('/') {
                load = (
                    toks[0].parse().unwrap_or(0.0),
                    toks[1].parse().unwrap_or(0.0),
                    toks[2].parse().unwrap_or(0.0),
                );
                continue;
            }
            // uptime：12345.67 23456.89
            if toks.len() == 2 {
                if let (Ok(up), Ok(_)) = (toks[0].parse::<f64>(), toks[1].parse::<f64>()) {
                    uptime = up as u64;
                    continue;
                }
            }
            // ps 行：pid comm... pcpu pmem
            if toks.len() >= 4 {
                if let (Ok(pid), Ok(cpu), Ok(mem)) = (
                    toks[0].parse::<u32>(),
                    toks[toks.len() - 2].parse::<f64>(),
                    toks[toks.len() - 1].parse::<f64>(),
                ) {
                    procs.push(ProcInfo {
                        pid,
                        name: toks[1..toks.len() - 2].join(" "),
                        cpu,
                        mem,
                    });
                }
            }
        }

        if !have_cpu_line || mem_total == 0 {
            return None; // 块不完整（首个半块或输出被截断）
        }

        let cpu = match (self.prev_cpu, cpu_now) {
            (Some((pt, pi)), Some((t, i))) if t > pt => {
                let dt = t - pt;
                let di = i.saturating_sub(pi);
                ((dt - di) as f64 / dt as f64 * 100.0).clamp(0.0, 100.0)
            }
            _ => 0.0,
        };
        self.prev_cpu = cpu_now;

        let now = Instant::now();
        let (rx_rate, tx_rate) = match self.prev_net {
            Some((prx, ptx, at)) => {
                let secs = now.duration_since(at).as_secs_f64().max(0.5);
                (
                    rx.saturating_sub(prx) as f64 / secs,
                    tx.saturating_sub(ptx) as f64 / secs,
                )
            }
            None => (0.0, 0.0),
        };
        self.prev_net = Some((rx, tx, now));

        // 老内核无 MemAvailable 时回退
        if mem_avail == 0 {
            mem_avail = mem_free + buffers + cached;
        }
        let mem_used = mem_total.saturating_sub(mem_avail);

        // 瞬时 CPU：两次采样间 utime+stime 差值 ÷ 时长 ÷ USER_HZ(100)，与 top 同口径；
        // 首帧无历史记 0，下一帧起正常；多核进程可超 100%；BusyBox 无 --sort 时回退 ps 均值
        let now = Instant::now();
        if !proc_ticks.is_empty() {
            for p in procs.iter_mut() {
                if let (Some(&ticks), Some(&(pt, at))) = (proc_ticks.get(&p.pid), self.prev_procs.get(&p.pid)) {
                    let secs = now.duration_since(at).as_secs_f64().max(0.5);
                    let d = ticks.saturating_sub(pt) as f64;
                    p.cpu = ((d / 100.0 / secs) * 100.0).max(0.0);
                    p.cpu = (p.cpu * 10.0).round() / 10.0;
                } else {
                    p.cpu = 0.0;
                }
            }
            self.prev_procs = proc_ticks
                .into_iter()
                .map(|(pid, t)| (pid, (t, now)))
                .collect();
            procs.sort_by(|a, b| b.cpu.partial_cmp(&a.cpu).unwrap_or(std::cmp::Ordering::Equal));
        }
        procs.truncate(8);

        if dirs.is_empty() {
            dirs = self.last_dirs.clone();
        } else {
            dirs.sort_by(|a, b| b.used.cmp(&a.used));
            self.last_dirs = dirs.clone();
        }

        Some(MonitorStats {
            cpu: (cpu * 10.0).round() / 10.0,
            mem_used,
            mem_total,
            swap_used: swap_total.saturating_sub(swap_free),
            swap_total,
            rx_rate,
            tx_rate,
            disk_used,
            disk_total,
            load1: load.0,
            load5: load.1,
            load15: load.2,
            uptime,
            os,
            kernel,
            hostname,
            ip,
            procs,
            dirs,
        })
    }
}