use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{json, Map, Value};

pub const SUBSONIC_VERSION: &str = "1.16.1";
pub const SERVER_TYPE: &str = "NavidromeReworked";
pub const SERVER_VERSION: &str = "1.0.0";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResponseFormat {
    Xml,
    Json,
    Jsonp(String),
}

impl ResponseFormat {
    pub fn from_params(f: Option<&str>, callback: Option<&str>) -> Self {
        match f.map(str::trim).unwrap_or("").to_ascii_lowercase().as_str() {
            "json" => Self::Json,
            "jsonp" => {
                let cb = callback
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '.' || c == '$'))
                    .unwrap_or("callback")
                    .to_string();
                Self::Jsonp(cb)
            }
            _ => Self::Xml,
        }
    }
}

pub fn subsonic_ok(format: &ResponseFormat, body: Value) -> Response {
    let mut root = Map::new();
    root.insert("status".to_string(), Value::String("ok".to_string()));
    root.insert(
        "version".to_string(),
        Value::String(SUBSONIC_VERSION.to_string()),
    );
    root.insert("type".to_string(), Value::String(SERVER_TYPE.to_string()));
    root.insert(
        "serverVersion".to_string(),
        Value::String(SERVER_VERSION.to_string()),
    );
    root.insert("openSubsonic".to_string(), Value::Bool(true));

    if let Value::Object(extra) = body {
        for (k, v) in extra {
            root.insert(k, v);
        }
    }

    render_envelope(format, Value::Object(root))
}

pub fn subsonic_error(format: &ResponseFormat, code: u16, message: impl Into<String>) -> Response {
    let mut root = Map::new();
    root.insert("status".to_string(), Value::String("failed".to_string()));
    root.insert(
        "version".to_string(),
        Value::String(SUBSONIC_VERSION.to_string()),
    );
    root.insert("type".to_string(), Value::String(SERVER_TYPE.to_string()));
    root.insert(
        "serverVersion".to_string(),
        Value::String(SERVER_VERSION.to_string()),
    );
    root.insert("openSubsonic".to_string(), Value::Bool(true));
    root.insert(
        "error".to_string(),
        json!({
            "code": code,
            "message": message.into(),
        }),
    );

    render_envelope(format, Value::Object(root))
}

fn render_envelope(format: &ResponseFormat, inner: Value) -> Response {
    match format {
        ResponseFormat::Json => {
            let full = json!({ "subsonic-response": inner });
            let body = serde_json::to_string(&full).unwrap_or_else(|_| "{}".to_string());
            (
                StatusCode::OK,
                [(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/json; charset=utf-8"),
                )],
                body,
            )
                .into_response()
        }
        ResponseFormat::Jsonp(cb) => {
            let full = json!({ "subsonic-response": inner });
            let json_text = serde_json::to_string(&full).unwrap_or_else(|_| "{}".to_string());
            let body = format!("{cb}({json_text});");
            (
                StatusCode::OK,
                [(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/javascript; charset=utf-8"),
                )],
                body,
            )
                .into_response()
        }
        ResponseFormat::Xml => {
            let mut xml = String::from(r#"<?xml version="1.0" encoding="UTF-8"?>"#);
            xml.push('\n');
            write_xml_object(&mut xml, "subsonic-response", &inner, true);
            (
                StatusCode::OK,
                [(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/xml; charset=utf-8"),
                )],
                xml,
            )
                .into_response()
        }
    }
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if (ch < '\u{20}' && !matches!(ch, '\t' | '\n' | '\r'))
            || matches!(ch, '\u{7F}' | '\u{FFFE}' | '\u{FFFF}')
        {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn scalar_to_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        Value::Null | Value::Array(_) | Value::Object(_) => None,
    }
}

fn is_text_content_tag(tag_name: &str) -> bool {
    matches!(tag_name, "genre" | "lyrics" | "line")
}

fn is_artist_info_child_field(tag_name: &str, key: &str) -> bool {
    matches!(tag_name, "artistInfo" | "artistInfo2")
        && matches!(
            key,
            "biography"
                | "musicBrainzId"
                | "lastFmUrl"
                | "smallImageUrl"
                | "mediumImageUrl"
                | "largeImageUrl"
        )
}

fn write_xml_object(out: &mut String, tag_name: &str, val: &Value, is_root: bool) {
    let Value::Object(map) = val else {
        if let Some(text) = scalar_to_string(val) {
            out.push('<');
            out.push_str(tag_name);
            out.push('>');
            out.push_str(&xml_escape(&text));
            out.push_str("</");
            out.push_str(tag_name);
            out.push('>');
        }
        return;
    };

    out.push('<');
    out.push_str(tag_name);
    if is_root {
        out.push_str(r#" xmlns="http://subsonic.org/restapi""#);
    }

    let mut text_node: Option<String> = None;
    let mut children: Vec<(&String, &Value)> = Vec::new();

    for (k, v) in map {
        if k == "value" && is_text_content_tag(tag_name) {
            text_node = scalar_to_string(v);
            continue;
        }
        match v {
            Value::Null => {}
            Value::Object(_) | Value::Array(_) => children.push((k, v)),
            _ if is_artist_info_child_field(tag_name, k) => children.push((k, v)),
            _ => {
                if let Some(attr_val) = scalar_to_string(v) {
                    out.push(' ');
                    out.push_str(k);
                    out.push_str("=\"");
                    out.push_str(&xml_escape(&attr_val));
                    out.push('"');
                }
            }
        }
    }

    if children.is_empty() && text_node.is_none() {
        out.push_str("/>");
        return;
    }

    out.push('>');

    for (k, v) in children {
        match v {
            Value::Array(arr) => {
                for item in arr {
                    write_xml_object(out, k, item, false);
                }
            }
            _ => write_xml_object(out, k, v, false),
        }
    }

    if let Some(text) = text_node {
        out.push_str(&xml_escape(&text));
    }

    out.push_str("</");
    out.push_str(tag_name);
    out.push('>');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_subsonic_xml_edges_correctly() {
        let payload = json!({
            "genres": {
                "genre": [
                    { "value": "Rock & Roll", "songCount": 12, "albumCount": 3 }
                ]
            },
            "lyricsList": {
                "structuredLyrics": [
                    {
                        "synced": true,
                        "lang": "en",
                        "line": [
                            { "start": 1200, "value": "Hello <World>" }
                        ]
                    }
                ]
            },
            "user": {
                "username": "alice",
                "adminRole": true,
                "folder": [1]
            }
        });

        let mut root = Map::new();
        root.insert("status".to_string(), Value::String("ok".to_string()));
        root.insert("version".to_string(), Value::String("1.16.1".to_string()));
        if let Value::Object(obj) = payload {
            for (k, v) in obj {
                root.insert(k, v);
            }
        }

        let mut xml = String::new();
        write_xml_object(&mut xml, "subsonic-response", &Value::Object(root), true);

        assert!(xml.contains(r#"xmlns="http://subsonic.org/restapi""#));
        assert!(xml.contains(r#"songCount="12""#));
        assert!(xml.contains(">Rock &amp; Roll</genre>"));
        assert!(xml.contains(r#"<line start="1200">Hello &lt;World&gt;</line>"#));
        assert!(xml.contains("<folder>1</folder>"));
    }

    #[test]
    fn write_xml_object_strips_control_chars_keeps_newline_tab() {
        let mut root = Map::new();
        root.insert("status".to_string(), Value::String("ok".to_string()));
        root.insert(
            "badAttr".to_string(),
            Value::String("A\x00B\x08C\x0BD\x1FE\x7FF\u{FFFE}G\u{FFFF}H\tI\nJ".to_string()),
        );
        root.insert(
            "genre".to_string(),
            json!({
                "value": "Rock\x00\x08\x0B\x1F\x7F\t&\nRoll"
            }),
        );

        let mut xml = String::new();
        write_xml_object(&mut xml, "subsonic-response", &Value::Object(root), true);

        assert!(xml.contains("badAttr=\"ABCDEFGH\tI\nJ\""), "xml was: {xml}");
        assert!(xml.contains("<genre>Rock\t&amp;\nRoll</genre>"), "xml was: {xml}");
        for bad in ['\x00', '\x08', '\x0B', '\x1F', '\x7F', '\u{FFFE}', '\u{FFFF}'] {
            assert!(!xml.contains(bad), "unexpected control char {bad:?} in xml");
        }
    }

    #[test]
    fn write_xml_object_serializes_artist_info_fields_as_child_elements() {
        let mut root = Map::new();
        root.insert("status".to_string(), Value::String("ok".to_string()));
        root.insert(
            "artistInfo2".to_string(),
            json!({
                "biography": "Bio & details",
                "musicBrainzId": "mbid-123",
                "lastFmUrl": "https://last.fm/music/Test",
                "smallImageUrl": "http://localhost/rest/getCoverArt.view?id=al-1&s=1",
                "mediumImageUrl": "http://localhost/rest/getCoverArt.view?id=al-1&s=2",
                "largeImageUrl": "http://localhost/rest/getCoverArt.view?id=al-1&s=3",
                "similarArtist": [
                    { "id": "ar-2", "name": "Other", "albumCount": 1 }
                ]
            }),
        );

        let mut xml = String::new();
        write_xml_object(&mut xml, "subsonic-response", &Value::Object(root), true);

        assert!(xml.contains("<artistInfo2>"), "expected no attributes on <artistInfo2>, got: {xml}");
        assert!(xml.contains("<biography>Bio &amp; details</biography>"), "xml was: {xml}");
        assert!(xml.contains("<musicBrainzId>mbid-123</musicBrainzId>"), "xml was: {xml}");
        assert!(xml.contains("<lastFmUrl>https://last.fm/music/Test</lastFmUrl>"), "xml was: {xml}");
        assert!(xml.contains("<smallImageUrl>http://localhost/rest/getCoverArt.view?id=al-1&amp;s=1</smallImageUrl>"), "xml was: {xml}");
        assert!(xml.contains("<mediumImageUrl>http://localhost/rest/getCoverArt.view?id=al-1&amp;s=2</mediumImageUrl>"), "xml was: {xml}");
        assert!(xml.contains("<largeImageUrl>http://localhost/rest/getCoverArt.view?id=al-1&amp;s=3</largeImageUrl>"), "xml was: {xml}");
        assert!(xml.contains(r#"<similarArtist"#), "xml was: {xml}");
    }
}
