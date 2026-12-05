fn words(input: &str) -> String {
    input.to_lowercase().split(|c: char| !c.is_alphanumeric())
        .filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

pub fn repair_fixed_mode(input: &str) -> Option<&'static str> {
    match words(input).as_str() {
        "милачат и игра" | "милачат игра" | "милачат и игр" |
        "милачат и игру" | "милачат и игре" => Some("Мила, чат и игра"),
        "милов ключи стандартной режим" | "милов ключи стандартный режим" |
        "милав ключи стандартной режим" | "милав ключи стандартный режим" |
        "мила в ключи стандартный режим" => Some("Мила, стандартный режим"),
        _ => None,
    }
}

pub fn might_be_wake(input: &str) -> bool {
    matches!(words(input).as_str(),"нила"|"нило")
}

pub fn is_verified_wake(input: &str) -> bool {
    matches!(words(input).as_str(),"мила"|"мило")
}

pub fn might_be_incomplete_read(input: &str) -> bool {
    let normalized = words(input);
    let Some(tail) = normalized.strip_prefix("мила ").or_else(|| normalized.strip_prefix("мило ")) else { return false; };
    if is_verified_read(input) { return false; }
    matches!(tail, "прочитай" | "прочитать" | "прочитать от" | "прочитай от" |
        "зачитать" | "зачитай" | "зачита и чат") ||
        tail.starts_with("зачитай последние ") || tail.starts_with("прочитай последние ")
}

pub fn is_verified_read(input: &str) -> bool {
    let normalized = words(input);
    let Some(tail) = normalized.strip_prefix("мила ").or_else(|| normalized.strip_prefix("мило ")) else { return false; };
    matches!(tail, "прочитай чат" | "прочитать чат" | "зачитай чат" | "зачетай чат" |
        "прочти чат" | "почитай чат") ||
        (["прочитай последние ", "зачитай последние "].iter().any(|prefix| tail.starts_with(prefix))
            && ["сообщений из чата", "сообщения из чата", "сообщений", "сообщения"].iter().any(|suffix| tail.ends_with(suffix)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixes_measured_tiny_variants_only_when_the_whole_phrase_matches() {
        assert_eq!(repair_fixed_mode("Милачат и игра."),Some("Мила, чат и игра"));
        assert_eq!(repair_fixed_mode("Милов ключи стандартной режим."),Some("Мила, стандартный режим"));
        assert_eq!(repair_fixed_mode("Он сказал: Милачат и игра."),None);
    }
    #[test]
    fn confirms_a_standalone_misheard_name() {
        assert!(might_be_wake("Нила."));
        assert!(is_verified_wake("Мила!"));
        assert!(!is_verified_wake("Нила."));
        assert!(!might_be_wake("Нила, прочитай чат"));
    }
    #[test]
    fn requires_base_to_confirm_a_damaged_read_command() {
        assert!(might_be_incomplete_read("Мила прочитать от."));
        assert!(might_be_incomplete_read("Мила зачитай последние 500-очи не изчета."));
        assert!(!might_be_incomplete_read("Мила прочитай чат."));
        assert!(is_verified_read("Мила прочитай чат."));
        assert!(is_verified_read("Мила, зачитай последние 5 сообщения из чата."));
        assert!(!is_verified_read("Мила прочитать от."));
        assert!(!might_be_incomplete_read("Скажи Миле прочитать от"));
    }
}
