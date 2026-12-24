//! Whatever DATABASE_URL and the environment say, the snapshot reader dials the servers
//! the site dials, or refuses to start (#993). The site reads the same URL with postgres.js,
//! so `site_dials` says what that driver does with the parts a URL was put together from.

use postgres::config::Host;
use proptest::collection::vec;
use proptest::option;
use proptest::prelude::*;
use proptest::sample::select;

use super::*;
use crate::property_helpers::runs;

type Env = std::result::Result<String, VarError>;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Port {
    None,
    Empty,
    Named(u16),
}

/// One entry of a host list. A name that starts with a slash is a socket folder, and one with
/// no name may still have a port.
#[derive(Clone, Debug)]
struct Entry {
    name: &'static str,
    port: Port,
}

#[derive(Clone, Debug)]
enum Value {
    /// `?host` with no equals sign.
    Bare,
    /// `?host=`, or a list of hosts.
    Hosts(Vec<Entry>),
    /// `?port=`, or a port.
    Port(Option<u16>),
    Text(&'static str),
}

#[derive(Clone, Debug)]
struct Setting {
    key: &'static str,
    /// Which letters of the key are percent-encoded.
    encoded: Vec<bool>,
    value: Value,
    /// Whether the value's reserved characters are percent-encoded.
    encoded_value: bool,
    /// An empty pair before it, as in `&&`.
    gap: bool,
}

#[derive(Clone, Debug)]
struct Url {
    credentials: &'static str,
    hosts: Vec<Entry>,
    settings: Vec<Setting>,
}

fn is_socket(name: &str) -> bool {
    name.starts_with('/')
}

fn percent(text: &str, encode: impl Fn(usize, char) -> bool) -> String {
    let byte = |b: &u8| format!("%{b:02X}");
    text.chars()
        .enumerate()
        .map(|(i, c)| match encode(i, c) {
            true => c.to_string().as_bytes().iter().map(byte).collect(),
            false => c.to_string(),
        })
        .collect()
}

fn list(entries: &[Entry], encode: bool) -> String {
    let written: Vec<String> = entries
        .iter()
        .map(|Entry { name, port }| {
            let name = match name.contains(':') {
                true => format!("[{name}]"),
                false => (*name).to_owned(),
            };
            let name = percent(&name, |_, c| encode && matches!(c, '/' | '@'));
            match port {
                Port::None => name,
                Port::Empty => format!("{name}:"),
                Port::Named(port) => format!("{name}:{port}"),
            }
        })
        .collect();
    written.join(",")
}

impl Setting {
    fn written(&self) -> String {
        let key = percent(self.key, |i, _| self.encoded.get(i) == Some(&true));
        let value = match &self.value {
            Value::Bare => return key,
            Value::Hosts(entries) => list(entries, self.encoded_value),
            Value::Port(port) => port.map(|port| port.to_string()).unwrap_or_default(),
            Value::Text(text) => (*text).to_owned(),
        };
        format!("{key}={value}")
    }

    fn hosts(&self) -> &[Entry] {
        match &self.value {
            Value::Hosts(entries) if !list(entries, false).is_empty() => entries,
            _ => &[],
        }
    }

    fn port(&self) -> Option<u16> {
        match self.value {
            Value::Port(port) => port,
            _ => None,
        }
    }
}

impl Url {
    fn written(&self) -> String {
        let query: Vec<String> = self
            .settings
            .iter()
            .flat_map(|s| [s.gap.then(String::new), Some(s.written())])
            .flatten()
            .collect();
        format!(
            "postgresql://{}{}/cards?{}",
            self.credentials,
            list(&self.hosts, true),
            query.join("&")
        )
    }

    fn last(&self, key: &str) -> Option<&Setting> {
        self.settings.iter().rfind(|setting| setting.key == key)
    }

    /// The same URL with only the last host and the last port setting, and neither if empty.
    fn settled(&self) -> Url {
        let mut left = ["host", "port"].map(|key| (key, self.last(key)));
        let mut settings: Vec<Setting> = self.settings.iter().rev().cloned().collect();
        settings.retain(|setting| {
            let Some((_, last)) = left.iter_mut().find(|(key, _)| *key == setting.key) else {
                return true;
            };
            last.take().is_some() && !(setting.hosts().is_empty() && setting.port().is_none())
        });
        settings.reverse();
        Url {
            settings,
            ..self.clone()
        }
    }
}

/// The servers postgres.js tries for this URL, or None when it can't tell or the imports would
/// try others. The last host setting beats the URL's hosts unless it is empty, and one name in
/// PGHOST counts when the URL has neither. A list that starts with a socket is that socket alone.
/// The imports dial a port setting, or else the one after the URL's first server.
fn site_dials(url: &Url, pghost: &[Entry], pgport: Option<&str>) -> Option<Vec<(Host, u16)>> {
    let entries = |hosts: &[Entry]| -> Vec<Entry> {
        let written = |entry: &&Entry| !entry.name.is_empty() || entry.port != Port::None;
        hosts.iter().filter(written).cloned().collect()
    };
    let in_url = entries(&url.hosts);
    let own = |entry: &Entry| match entry.port {
        Port::Named(port) => Some(port),
        Port::None | Port::Empty => None,
    };
    let port_setting = url.last("port").and_then(Setting::port);
    let imports_port = port_setting.or(in_url.first().and_then(own));
    let setting = url.last("host").map_or(&[][..], Setting::hosts);
    let hosts = if !setting.is_empty() {
        entries(setting)
    } else if in_url.iter().any(|entry| !entry.name.is_empty()) {
        in_url
    } else {
        // PGHOST must be one name. The imports can't read a port in it, the brackets that an
        // IPv6 address has here, or a port in the URL without a server.
        match pghost {
            [host] if host.port == Port::None && !["", "::1"].contains(&host.name) => {
                in_url.is_empty().then(|| vec![host.clone()])?
            }
            _ => return None,
        }
    };
    let default = match pgport {
        None | Some("") => Some(5432),
        Some(port) => port.parse().ok().filter(|&port| port != 0),
    };
    let first = hosts.first()?;
    let dials: Vec<(Host, u16)> = if is_socket(first.name) {
        let port = own(first).or(port_setting).or(default)?;
        vec![(Host::Unix(first.name.into()), port)]
    } else {
        hosts
            .iter()
            .filter(|entry| !is_socket(entry.name))
            .map(|entry| {
                let port = port_setting.or(own(entry)).or(default)?;
                let name = match entry.name {
                    "" => "localhost",
                    name => name,
                };
                Some((Host::Tcp(name.into()), port))
            })
            .collect::<Option<_>>()?
    };
    match (imports_port, &dials[..]) {
        (Some(port), [(_, chosen)]) if port != *chosen => None,
        _ => Some(dials),
    }
}

/// The hosts the driver tries for a config and the port of each. One port serves every host.
fn dialed(config: &Config) -> (Vec<Host>, Vec<u16>) {
    let hosts = config.get_hosts().to_vec();
    let ports = match config.get_ports() {
        [port] => vec![*port; hosts.len()],
        ports => ports.to_vec(),
    };
    (hosts, ports)
}

fn env(pghost: &[Entry], pgport: Option<&str>) -> impl Fn(&str) -> Env {
    let (pghost, pgport) = (list(pghost, false), pgport.map(str::to_owned));
    move |name| match name {
        "PGHOST" => Ok(pghost.clone()),
        "PGPORT" => pgport.clone().ok_or(VarError::NotPresent),
        "USER" => account().ok_or(VarError::NotPresent),
        _ => Err(VarError::NotPresent),
    }
}

fn port_number() -> impl Strategy<Value = u16> {
    // 5432 often, because that is the port the driver makes up for a host without one.
    prop_oneof![Just(5432), 5500..5504u16, 1..=u16::MAX]
}

fn entry() -> impl Strategy<Value = Entry> {
    let name = select(vec![
        "localhost",
        "b",
        "db.example",
        "::1",
        "/run/a",
        "/run/b@c",
        "",
    ]);
    let port = prop_oneof![
        3 => Just(Port::None),
        1 => Just(Port::Empty),
        2 => port_number().prop_map(Port::Named),
    ];
    (name, port).prop_map(|(name, port)| Entry { name, port })
}

fn setting() -> impl Strategy<Value = Setting> {
    let keyed = prop_oneof![
        3 => prop_oneof![
            1 => Just(Value::Bare),
            1 => Just(Value::Hosts(Vec::new())),
            3 => vec(entry(), 1..4).prop_map(Value::Hosts),
        ].prop_map(|value| ("host", value)),
        3 => prop_oneof![
            1 => Just(Value::Bare),
            1 => Just(Value::Port(None)),
            3 => port_number().prop_map(|port| Value::Port(Some(port))),
        ].prop_map(|value| ("port", value)),
        1 => Just(("application_name", Value::Text("local@tool"))),
        1 => Just(("connect_timeout", Value::Text("5"))),
    ];
    (
        keyed,
        prop_oneof![Just(Vec::new()), vec(any::<bool>(), 4)],
        any::<bool>(),
        any::<bool>(),
    )
        .prop_map(|((key, value), encoded, encoded_value, gap)| Setting {
            key,
            encoded,
            value,
            encoded_value,
            gap,
        })
}

fn url() -> impl Strategy<Value = Url> {
    (
        select(vec!["", "probe@", "probe:se@cret@"]),
        vec(entry(), 0..4),
        vec(setting(), 0..5),
    )
        .prop_map(|(credentials, hosts, settings)| Url {
            credentials,
            hosts,
            settings,
        })
}

/// PGPORT unset, empty, a port or not a port.
fn pgport() -> impl Strategy<Value = Option<&'static str>> {
    option::of(select(vec![
        "", "5499", "5499", "0", "65536", "notaport", " 5432",
    ]))
}

fn pghost() -> impl Strategy<Value = Vec<Entry>> {
    vec(entry(), 0..4)
}

/// Some text and one way to write it in a URL.
#[derive(Clone, Debug)]
struct Part {
    text: String,
    written: String,
}

/// Text with at signs and the characters that part a URL. An @ is written as it is or
/// percent-encoded, and every other reserved character is percent-encoded.
fn part() -> impl Strategy<Value = Part> {
    let letter = select(vec![
        'a', 'b', '@', '@', ':', '/', '?', '%', '&', '=', '+', 'é',
    ]);
    vec((letter, any::<bool>()), 1..8).prop_map(|letters| {
        let text: String = letters.iter().map(|(letter, _)| letter).collect();
        let written = percent(&text, |i, c| match c {
            '@' => letters[i].1,
            _ => !c.is_alphanumeric(),
        });
        Part { text, written }
    })
}

/// The account the tests run as, which every client takes for the user when nothing names one.
fn own() -> impl Strategy<Value = Part> {
    let text = account().unwrap();
    let written = percent(&text, |_, c| !c.is_alphanumeric());
    Just(Part { text, written })
}

proptest! {
    #![proptest_config(runs(1000))]

    #[test]
    fn dials_the_servers_the_site_dials_or_refuses(
        url in url(),
        pghost in pghost(),
        pgport in pgport(),
    ) {
        let text = url.written();
        let config = config_with(&text, env(&pghost, pgport));
        match (config, site_dials(&url, &pghost, pgport)) {
            (Ok(config), Some(site)) => {
                prop_assert_eq!(dialed(&config), site.into_iter().unzip(), "{}", text)
            }
            (Err(Error(message)), None) => prop_assert!(
                message.contains("PGPORT isn't a port number")
                    || message.contains("names no server")
                    || message.contains("names two ports"),
                "{text}: {message}"
            ),
            (Ok(config), None) => prop_assert!(
                false,
                "{text} with PGHOST={pghost:?} and PGPORT={pgport:?} dials {:?}",
                dialed(&config)
            ),
            (Err(Error(message)), Some(_)) => prop_assert!(false, "{text}: {message}"),
        }
    }

    #[test]
    fn the_last_host_and_port_settings_decide_and_an_empty_one_counts_as_not_given(
        url in url(),
        pghost in pghost(),
        pgport in pgport(),
    ) {
        let (text, settled) = (url.written(), url.settled().written());
        let dials = |text: &str| {
            config_with(text, env(&pghost, pgport))
                .map(|config| dialed(&config))
                .map_err(|Error(message)| message)
        };
        prop_assert_eq!(dials(&text), dials(&settled), "{} and {}", text, settled);
    }

    #[test]
    fn keeps_every_part_of_a_url_wherever_an_at_sign_stands(
        user in option::of((part(), option::of(part()))),
        // A colon in a host list starts the port, encoded or not.
        socket in option::of(part().prop_filter("a port", |part| !part.text.contains(':'))),
        database in part(),
        application in part(),
        in_query in any::<bool>(),
    ) {
        let folder = socket.as_ref().map(|part| format!("/run/{}", part.text));
        let credentials = match &user {
            Some((user, Some(password))) => format!("{}:{}@", user.written, password.written),
            Some((user, None)) => format!("{}@", user.written),
            None => String::new(),
        };
        // An @ among the hosts would end the credentials, so there it is always encoded.
        let (host, setting) = match (&folder, &socket) {
            (Some(_), Some(part)) if in_query => (
                "localhost".to_owned(),
                format!("host=/run/{}&", part.written),
            ),
            (Some(folder), _) => (percent(folder, |_, c| !c.is_alphanumeric()), String::new()),
            _ => ("localhost".to_owned(), String::new()),
        };
        let text = format!(
            "postgresql://{credentials}{host}/{}?{setting}application_name={}",
            database.written, application.written
        );
        let config = match config_with(&text, env(&[], None)) {
            Ok(config) => config,
            Err(Error(message)) => return Err(TestCaseError::fail(format!("{text}: {message}"))),
        };
        let want = match &folder {
            Some(folder) => Host::Unix(folder.into()),
            None => Host::Tcp("localhost".into()),
        };
        prop_assert_eq!(config.get_hosts(), &[want][..], "{}", text);
        prop_assert_eq!(config.get_dbname(), Some(database.text.as_str()), "{}", text);
        prop_assert_eq!(
            config.get_application_name(),
            Some(application.text.as_str()),
            "{}",
            text
        );
        let (user, password) = match &user {
            Some((user, password)) => (Some(user.text.as_str()), password.as_ref()),
            None => (None, None),
        };
        prop_assert_eq!(config.get_user(), user, "{}", text);
        prop_assert_eq!(
            config.get_password(),
            password.map(|password| password.text.as_bytes()),
            "{}",
            text
        );
    }

    /// `user`, `password` and `database` are what the URL's settings, the URL itself and the
    /// environment give, the first of them first.
    #[test]
    fn opens_the_database_the_site_and_its_imports_open_as_the_same_user_or_refuses(
        user in vec(option::of(prop_oneof![part(), own()]), 5),
        password in vec(option::of(part()), 2),
        database in vec(option::of(part()), 3),
        same in any::<bool>(),
        in_middle in any::<bool>(),
    ) {
        let mut database = database;
        if same {
            database[0] = database[1].clone();
        }
        let written = |part: &Option<Part>| part.as_ref().map(|part| part.written.clone());
        let text = |part: &Option<Part>| part.as_ref().map(|part| part.text.clone());
        let mut settings = vec!["application_name=probe".to_owned()];
        for (key, part) in [("user", &user[0]), ("database", &database[0])] {
            let at = if in_middle { 0 } else { settings.len() };
            settings.splice(at..at, written(part).map(|value| format!("{key}={value}")));
        }
        let url = format!(
            "postgresql://{}{}@db.example/{}?{}",
            written(&user[1]).unwrap_or_default(),
            written(&password[0]).map_or_else(String::new, |password| format!(":{password}")),
            written(&database[1]).unwrap_or_default(),
            settings.join("&")
        );
        let config = config_with(&url, |name| {
            let value = match name {
                "PGUSERNAME" => text(&user[2]),
                "PGUSER" => text(&user[3]),
                "USER" => text(&user[4]),
                "PGPASSWORD" => text(&password[1]),
                "PGDATABASE" => text(&database[2]),
                _ => None,
            };
            value.ok_or(VarError::NotPresent)
        });
        let [user, password, database] =
            [user, password, database].map(|parts| parts.iter().map(text).collect::<Vec<_>>());
        let in_url = user[0].clone().or(user[1].clone());
        let site = user[2].clone().or(user[3].clone()).or(account());
        let imports = user[3].clone().or(user[4].clone());
        let refusal = if database[0].is_some() && database[0] != database[1] {
            Some("database setting")
        } else if database[1].is_none() {
            Some("names no database")
        } else if in_url.is_none() && (site != account() || imports != account()) {
            Some("names no user")
        } else {
            None
        };
        match (config, refusal) {
            (Ok(config), None) => {
                prop_assert_eq!(config.get_user().map(str::to_owned), in_url, "{}", url);
                let password = password.iter().flatten().next().cloned().map(String::into_bytes);
                prop_assert_eq!(config.get_password(), password.as_deref(), "{}", url);
                prop_assert_eq!(config.get_dbname(), database[1].as_deref(), "{}", url);
            }
            (Err(Error(message)), Some(refusal)) => {
                prop_assert!(message.contains(refusal), "{}: {}", url, message)
            }
            (Ok(_), Some(refusal)) => prop_assert!(false, "{url} was accepted: {refusal}"),
            (Err(Error(message)), None) => prop_assert!(false, "{url}: {message}"),
        }
    }

    #[test]
    fn refuses_a_hostaddr_setting_however_it_is_spelled_without_repeating_it(
        mut url in url(),
        encoded in vec(any::<bool>(), 8),
        address in select(vec!["127.0.0.2", "203.0.113.7", "2001:db8::7", "elsewhere", ""]),
        at in any::<prop::sample::Index>(),
    ) {
        let hostaddr = Setting {
            key: "hostaddr",
            encoded,
            value: Value::Text(address),
            encoded_value: false,
            gap: false,
        };
        url.settings.insert(at.index(url.settings.len() + 1), hostaddr);
        let text = url.written();
        let Err(Error(message)) = config_with(&text, env(&[], None)) else {
            return Err(TestCaseError::fail(format!("{text} was accepted")));
        };
        prop_assert!(message.contains("hostaddr"), "{}: {}", text, message);
        prop_assert!(
            address.is_empty() || !message.contains(address),
            "{}: {}",
            text,
            message
        );
    }
}
