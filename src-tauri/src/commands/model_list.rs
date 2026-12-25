use super::app_config::AppConfigState;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{redirect::Policy, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use tauri::Manager;

// Match the 10 s budget for a JSON list in download::get_github_release_by_version.
const MODEL_LIST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelField {
    project: String,
    option: String,
    input: String,
    revision: String,
}

// Only used inside MXU. Neither transport accepts an address or a password from the caller.
struct ModelConnection {
    base_url: String,
    api_key: String,
}

#[derive(Serialize, PartialEq, Debug)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ModelListResult {
    Ok { models: Vec<String> },
    Address,
    MissingKey,
    Unauthorized,
    Forbidden,
    Http { code: u16 },
    Network,
    InvalidResponse,
    Settings,
}

fn input_field<'a>(options: &'a Value, name: &str, password: bool) -> Option<&'a Value> {
    let option = options.get(name)?;
    let [field] = option.get("inputs")?.as_array()?.as_slice() else {
        return None;
    };
    (option["type"] == "input" && (field["password"] == true) == password).then_some(field)
}

fn connection(
    pi: &Value,
    config: &Value,
    field: &ModelField,
) -> Result<ModelConnection, ModelListResult> {
    let bad = || ModelListResult::Settings;
    let options = &pi["option"];
    if pi["name"].as_str() != Some(field.project.as_str()) {
        return Err(bad());
    }
    let source = options[&field.option]["inputs"]
        .as_array()
        .and_then(|inputs| {
            inputs
                .iter()
                .find(|i| i["name"].as_str() == Some(field.input.as_str()) && i["password"] != true)
        })
        .and_then(|i| i.get("model_source"))
        .ok_or_else(bad)?;
    if source["type"] != "openai_models" {
        return Err(bad());
    }
    let base_option = source["base_url"].as_str().ok_or_else(bad)?;
    let key_option = source["api_key"].as_str().ok_or_else(bad)?;
    let base = input_field(options, base_option, false).ok_or_else(bad)?;
    let base_name = base["name"].as_str().ok_or_else(bad)?;
    let key = input_field(options, key_option, true).ok_or_else(bad)?;
    let key_name = key["name"].as_str().ok_or_else(bad)?;
    let saved = &config["globalOptionValues"];
    let base_url = saved[base_option]["values"][base_name]
        .as_str()
        .or_else(|| base["default"].as_str())
        .unwrap_or("");
    let encoded = saved[key_option]["encryptedValues"][key_name]
        .as_str()
        .ok_or(ModelListResult::MissingKey)?;
    // Match MXU's secretCrypto.ts/buildInputSecretKey for this declared password only.
    let material = format!("MXU-INPUT-{}-{key_option}-{key_name}", field.project);
    let mut bytes = STANDARD
        .decode(encoded)
        .map_err(|_| ModelListResult::MissingKey)?;
    for (value, mask) in bytes.iter_mut().zip(material.bytes().cycle()) {
        *value ^= mask;
    }
    let api_key = String::from_utf8(bytes).map_err(|_| ModelListResult::MissingKey)?;
    Ok(ModelConnection {
        base_url: base_url.to_owned(),
        api_key,
    })
}

#[derive(Deserialize)]
struct ModelPage {
    data: Vec<Model>,
}

#[derive(Deserialize)]
struct Model {
    id: String,
}

fn models_url(base: &str) -> Option<Url> {
    let mut url = Url::parse(base.trim()).ok()?;
    if url.scheme() != "https"
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    url.path_segments_mut().ok()?.pop_if_empty().push("models");
    Some(url)
}

// P4b0 measured 404 for this specific strict endpoint, 200 for the official root.
fn deepseek_alternate(url: &Url, status: StatusCode) -> Option<Url> {
    if status == StatusCode::NOT_FOUND && url.as_str() == "https://api.deepseek.com/beta/models" {
        url.join("/models").ok()
    } else {
        None
    }
}

fn http_error(status: StatusCode) -> ModelListResult {
    match status {
        StatusCode::UNAUTHORIZED => ModelListResult::Unauthorized,
        StatusCode::FORBIDDEN => ModelListResult::Forbidden,
        StatusCode::NOT_FOUND => ModelListResult::Address,
        status => ModelListResult::Http {
            code: status.as_u16(),
        },
    }
}

fn model_ids(page: ModelPage) -> ModelListResult {
    let mut models = Vec::with_capacity(page.data.len());
    for item in page.data {
        if item.id.trim().is_empty() {
            return ModelListResult::InvalidResponse;
        }
        models.push(item.id);
    }
    models.sort();
    models.dedup();
    ModelListResult::Ok { models }
}

#[tauri::command]
pub async fn list_openai_models(app: tauri::AppHandle, field: ModelField) -> ModelListResult {
    let state = app.state::<Arc<AppConfigState>>();
    list_from_settings(&state, field).await
}

pub async fn list_from_settings(state: &AppConfigState, field: ModelField) -> ModelListResult {
    let request = {
        let Ok(pi) = state.project_interface.lock() else {
            return ModelListResult::Settings;
        };
        let Some(pi) = pi.as_ref() else {
            return ModelListResult::Settings;
        };
        let Ok(snapshot) = state.snapshot() else {
            return ModelListResult::Settings;
        };
        if snapshot.revision != field.revision {
            return ModelListResult::Settings;
        }
        match connection(pi, &snapshot.config, &field) {
            Ok(connection) => connection,
            Err(reason) => return reason,
        }
    };
    let Some(url) = models_url(&request.base_url) else {
        return ModelListResult::Address;
    };
    let key = request.api_key.trim();
    if key.is_empty() {
        return ModelListResult::MissingKey;
    }
    let Ok(client) = Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .build()
    else {
        return ModelListResult::Network;
    };
    fetch_models(&client, url, key).await
}

async fn fetch_models(client: &Client, url: Url, key: &str) -> ModelListResult {
    let fetch = async {
        let get = |url: Url| client.get(url).bearer_auth(key).send();
        let Ok(mut response) = get(url.clone()).await else {
            return ModelListResult::Network;
        };
        if let Some(alternate) = deepseek_alternate(&url, response.status()) {
            response = match get(alternate).await {
                Ok(response) => response,
                Err(_) => return ModelListResult::Network,
            };
        }
        if !response.status().is_success() {
            return http_error(response.status());
        }
        match response.json().await {
            Ok(page) => model_ids(page),
            Err(_) => ModelListResult::InvalidResponse,
        }
    };
    tokio::time::timeout(MODEL_LIST_TIMEOUT, fetch)
        .await
        .unwrap_or(ModelListResult::Network)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn picker_interface() -> Value {
        json!({"name":"Demo", "option":{
            "picker":{"type":"input","inputs":[{"name":"model","model_source":{
                "type":"openai_models","base_url":"server","api_key":"password"}}]},
            "server":{"type":"input","inputs":[{"name":"url","default":"https://example.test/v1"}]},
            "password":{"type":"input","inputs":[{"name":"key","password":true}]}
        }})
    }

    #[test]
    fn requests_only_reference_the_current_projects_declared_global_password() {
        let pi = picker_interface();
        let field = ModelField {
            project: "Demo".into(),
            option: "picker".into(),
            input: "model".into(),
            revision: "fixture".into(),
        };
        let marker = format!("test-only-{}", std::process::id());
        let material = b"MXU-INPUT-Demo-password-key";
        let cipher = STANDARD.encode(
            marker
                .bytes()
                .zip(material.iter().cycle())
                .map(|(a, b)| a ^ b)
                .collect::<Vec<_>>(),
        );
        let config = json!({"globalOptionValues":{"password":{"type":"input","encryptedValues":{"key":cipher}}}});
        let found = connection(&pi, &config, &field).unwrap();
        assert!(found.api_key == marker);
        assert_eq!(found.base_url, "https://example.test/v1");
        assert!(matches!(
            connection(&pi, &json!({}), &field),
            Err(ModelListResult::MissingKey)
        ));
        let mut wrong_def = pi.clone();
        wrong_def["option"]["password"]["inputs"][0]["password"] = json!(false);
        assert!(matches!(
            connection(&wrong_def, &config, &field),
            Err(ModelListResult::Settings)
        ));
        let other = ModelField {
            project: "Other".into(),
            ..field
        };
        assert!(matches!(
            connection(&pi, &config, &other),
            Err(ModelListResult::Settings)
        ));
    }

    #[test]
    fn preserves_compatible_base_paths_and_restricts_the_404_alternate() {
        for (base, path) in [
            ("https://api.deepseek.com/beta/", "/beta/models"),
            ("https://example.test/v1", "/v1/models"),
            ("https://example.test", "/models"),
        ] {
            let url = models_url(base).unwrap();
            assert_eq!(url.path(), path);
            let alt = deepseek_alternate(&url, StatusCode::NOT_FOUND);
            assert_eq!(
                alt.as_ref().map(Url::as_str),
                if base.contains("deepseek") {
                    Some("https://api.deepseek.com/models")
                } else {
                    None
                }
            );
            assert!(deepseek_alternate(&url, StatusCode::UNAUTHORIZED).is_none());
        }
        for base in [
            "http://example.test",
            "https://name@example.test",
            "not a url",
            "https://example.test?token=a",
            "https://example.test/#fragment",
        ] {
            assert!(models_url(base).is_none());
        }
    }

    #[test]
    fn both_transports_use_the_current_saved_revision_and_only_accept_references() {
        let state = AppConfigState::default();
        *state.project_interface.lock().unwrap() = Some(picker_interface());
        let mut reference = json!({"project":"Demo","option":"picker","input":"model",
            "revision":state.snapshot().unwrap().revision});
        let check = |value: &Value| {
            let field = serde_json::from_value(value.clone()).unwrap();
            tauri::async_runtime::block_on(list_from_settings(&state, field))
        };
        assert_eq!(check(&reference), ModelListResult::MissingKey);
        *state.config.lock().unwrap() = json!({"globalOptionValues":{}});
        assert_eq!(check(&reference), ModelListResult::Settings);
        reference["revision"] = json!(state.snapshot().unwrap().revision);
        assert_eq!(check(&reference), ModelListResult::MissingKey);
        reference["base_url"] = json!("https://example.test");
        assert!(serde_json::from_value::<ModelField>(reference).is_err());
    }

    #[test]
    fn times_out_while_reading_an_unfinished_model_list() {
        use tokio::{io::AsyncWriteExt, net::TcpListener, time::timeout};

        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let url =
                Url::parse(&format!("http://{}/models", listener.local_addr().unwrap())).unwrap();
            let client = Client::builder().no_proxy().build().unwrap();
            let query = tokio::spawn(async move { fetch_models(&client, url, "fixture").await });

            timeout(MODEL_LIST_TIMEOUT * 2, async {
                let (mut peer, _) = listener.accept().await.unwrap();
                peer.readable().await.unwrap();
                peer.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n{")
                    .await
                    .unwrap();
                assert_eq!(query.await.unwrap(), ModelListResult::Network);
            })
            .await
            .expect("model list kept waiting for the rest of the body");
        });
    }

    #[test]
    fn parses_model_ids_and_classifies_safe_errors() {
        let sample = json!({"data":[{"id":"b","owned_by":"demo"},{"id":"a"},{"id":"b"}]});
        assert_eq!(
            model_ids(serde_json::from_value(sample).unwrap()),
            ModelListResult::Ok {
                models: vec!["a".into(), "b".into()]
            }
        );
        assert_eq!(
            model_ids(ModelPage { data: vec![] }),
            ModelListResult::Ok { models: vec![] }
        );
        let blank = json!({"data":[{"id":"  "}]});
        assert_eq!(
            model_ids(serde_json::from_value(blank).unwrap()),
            ModelListResult::InvalidResponse
        );
        assert!(serde_json::from_value::<ModelPage>(json!({"error":"bad"})).is_err());
        assert!(serde_json::from_value::<ModelPage>(json!({"data":[{}]})).is_err());
        assert_eq!(
            http_error(StatusCode::UNAUTHORIZED),
            ModelListResult::Unauthorized
        );
        assert_eq!(
            http_error(StatusCode::FORBIDDEN),
            ModelListResult::Forbidden
        );
        assert_eq!(
            http_error(StatusCode::TOO_MANY_REQUESTS),
            ModelListResult::Http { code: 429 }
        );
    }
}
