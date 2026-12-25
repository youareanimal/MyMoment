//! Explain GitHub API access failures using validated, non-sensitive headers.
//! The API endpoint is fixed HTTPS with redirects disabled. Never expose error
//! bodies, proxy addresses, arbitrary header values, credentials or raw URLs.
use std::{fmt, time::{SystemTime, UNIX_EPOCH}};
use chrono::{DateTime, Local, NaiveDateTime, Utc};

#[derive(Debug)]
pub(super) struct Rejection(String);
impl fmt::Display for Rejection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str(&self.0) }
}
impl std::error::Error for Rejection {}

fn single<'a>(r: &'a ureq::Response, name: &str) -> Option<&'a str> {
    let values = r.all(name);
    // Duplicate/conflicting headers are ambiguous; don't guess.
    if values.len() == 1 { Some(values[0].trim()) } else { None }
}
fn number(value: &str) -> Option<u64> {
    if value.is_empty() || value.len() > 20 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}
fn quota(r: &ureq::Response) -> Option<(u64, u64)> {
    // Releases use the REST core resource. GitHub may omit the resource
    // header, but an explicit other or ambiguous resource is not our quota.
    let resources = r.all("X-RateLimit-Resource");
    if !resources.is_empty() && (resources.len() != 1 || resources[0].trim() != "core") {
        return None;
    }
    let limit = number(single(r, "X-RateLimit-Limit")?)?;
    let remaining = number(single(r, "X-RateLimit-Remaining")?)?;
    (limit > 0 && limit <= u64::from(u32::MAX) && remaining <= limit).then_some((remaining, limit))
}

// The GitHub API primary window is normally hourly. Bound displayed delays
// to a plausible maximum, reject stale/overflow timestamps, and do not invent
// a reset time for secondary limits (Retry-After supplies that instead).
const MAX_WAIT: u64 = 7 * 24 * 60 * 60;
fn valid_future(value: u64, now: u64) -> Option<u64> {
    let wait = value.checked_sub(now)?;
    (wait > 0 && wait <= MAX_WAIT).then_some(value)
}
fn retry_at(value: &str, now: u64) -> Option<u64> {
    let timestamp = if let Some(seconds) = number(value) {
        now.checked_add(seconds)?
    } else {
        // Standard HTTP-date is IMF-fixdate in GMT. Reject arbitrary strings,
        // including huge or invalid date values.
        if value.len() != 29 { return None; }
        let date = NaiveDateTime::parse_from_str(value, "%a, %d %b %Y %H:%M:%S GMT").ok()?;
        u64::try_from(date.and_utc().timestamp()).ok()?
    };
    valid_future(timestamp, now)
}
fn current_time() -> Option<u64> {
    Some(SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs())
}
fn wait_message(timestamp: u64, now: u64) -> Option<String> {
    let seconds = timestamp.checked_sub(now)?;
    let time = DateTime::<Utc>::from_timestamp(i64::try_from(timestamp).ok()?, 0)?;
    let local = time.with_timezone(&Local);
    let minutes = seconds / 60;
    let remainder = seconds % 60;
    Some(format!(
        "预计恢复时间：{}（本机时间，约 {} 分 {} 秒后）；届时请手动检查更新。",
        local.format("%Y-%m-%d %H:%M:%S %:z"), minutes, remainder
    ))
}

pub(super) fn explain(status: u16, response: &ureq::Response) -> Rejection {
    let q = quota(response);
    let exhausted = matches!(q, Some((0, _)));
    let now = current_time();
    let reset = if exhausted {
        now.and_then(|n| valid_future(number(single(response, "X-RateLimit-Reset")?)?, n))
    } else {
        None
    };
    let retry = now.and_then(|n| retry_at(single(response, "Retry-After")?, n));
    let limited = exhausted || status == 429 || retry.is_some();
    let mut message = if exhausted {
        format!("GitHub 暂时拒绝更新请求（HTTP {status}）：API 请求额度已用完。")
    } else if limited {
        format!("GitHub 暂时拒绝更新请求（HTTP {status}）：请求受到频率限制。")
    } else {
        format!("GitHub 拒绝更新请求（HTTP {status}）：更新接口访问被拒绝。")
    };
    if let Some((remaining, limit)) = q {
        message.push_str(&format!("API 剩余额度：{remaining}/{limit}。"));
    }
    if limited {
        // When both headers are valid, respect the later restriction.
        if let Some(at) = reset.into_iter().chain(retry).max().and_then(|at| wait_message(at, now?)) {
            message.push_str(&at);
        } else {
            message.push_str("无法确认恢复时间，请稍后手动检查更新。");
        }
    } else {
        message.push_str("请检查网络或访问权限后再试。");
    }
    Rejection(message)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retry_after_date_seconds_and_bounds() {
        let now = 1_798_171_014;
        assert_eq!(retry_at("90", now), Some(now + 90));
        let date = DateTime::<Utc>::from_timestamp((now + 120) as i64, 0).unwrap();
        let header = date.format("%a, %d %b %Y %H:%M:%S GMT").to_string();
        assert_eq!(retry_at(&header, now), Some(now + 120));
        for bad in ["0", "-10", "99999999999999999999", "604801", "not a date", "Sun, 06 Nov 1994 08:49:37 GMT"] {
            assert_eq!(retry_at(bad, now), None, "{bad}");
        }
    }
}
