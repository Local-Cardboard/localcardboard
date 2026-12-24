//! Whatever DATABASE_URL and the environment say, the snapshot reader dials the servers
//! the site dials, or refuses to start (#993). The site reads the same URL with postgres.js,
//! so `site_dials` says what that driver does with the parts a URL was put together from.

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

/// One entry of a host list. A name that starts with a slash is a socket folder.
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
            Value::Hosts(entries) => entries,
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

/// The servers postgres.js tries for this URL, or None when the port must come from PGPORT
/// and that isn't one. The last host setting beats the URL's hosts unless it is empty, and
/// a list that starts with a socket is that socket alone.
fn site_dials(url: &Url, pghost: &'static str, pgport: Option<&str>) -> Option<Vec<(Host, u16)>> {
    let from_env = [Entry {
        name: pghost,
        port: Port::None,
    }];
    let setting = url.last("host").map_or(&[][..], Setting::hosts);
    let hosts = [setting, &url.hosts, &from_env]
        .into_iter()
        .find(|hosts| !hosts.is_empty())?;
    let port_setting = url.last("port").and_then(Setting::port);
    let default = match pgport {
        None | Some("") => Some(5432),
        Some(port) => port.parse().ok().filter(|&port| port != 0),
    };
    let own = |entry: &Entry| match entry.port {
        Port::Named(port) => Some(port),
        Port::None | Port::Empty => None,
    };
    if is_socket(hosts[0].name) {
        let port = own(&hosts[0]).or(port_setting).or(default)?;
        return Some(vec![(Host::Unix(hosts[0].name.into()), port)]);
    }
    hosts
        .iter()
        .filter(|entry| !is_socket(entry.name))
        .map(|entry| {
            let port = port_setting.or(own(entry)).or(default)?;
            Some((Host::Tcp(entry.name.into()), port))
        })
        .collect()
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

fn env(pghost: &str, pgport: Option<&str>) -> impl Fn(&str) -> Env {
    let (pghost, pgport) = (pghost.to_owned(), pgport.map(str::to_owned));
    move |name| match name {
        "PGHOST" => Ok(pghost.clone()),
        "PGPORT" => pgport.clone().ok_or(VarError::NotPresent),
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

/// PGPORT unset, empty, a port or not a port. PGHOST always names one host without a port,
/// because the drivers differ on the rest. Unset, it means localhost to postgres.js and the
/// local socket to the reader. With a list or a port in it, the reader can't connect. It
/// can't either when the URL has a port and no host, as in postgresql://:5501/db.
fn pgport() -> impl Strategy<Value = Option<&'static str>> {
    option::of(select(vec![
        "", "5499", "5499", "0", "65536", "notaport", " 5432",
    ]))
}

fn pghost() -> impl Strategy<Value = &'static str> {
    select(vec!["/run/lcb", "pg.example"])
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

proptest! {
    #![proptest_config(runs(1000))]

    #[test]
    fn dials_the_servers_the_site_dials_or_refuses(
        url in url(),
        pghost in pghost(),
        pgport in pgport(),
    ) {
        let text = url.written();
        let config = config_with(&text, env(pghost, pgport));
        match (config, site_dials(&url, pghost, pgport)) {
            (Ok(config), Some(site)) => {
                prop_assert_eq!(dialed(&config), site.into_iter().unzip(), "{}", text)
            }
            (Err(Error(message)), None) => {
                prop_assert_eq!(message, "PGPORT isn't a port number", "{}", text)
            }
            (Ok(config), None) => prop_assert!(
                false,
                "{text} with PGPORT={pgport:?} dials {:?}",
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
            config_with(text, env(pghost, pgport))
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
        let config = match config_with(&text, env("/run/lcb", None)) {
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
        let Err(Error(message)) = config_with(&text, env("/run/lcb", None)) else {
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
