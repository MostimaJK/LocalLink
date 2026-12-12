use super::*;
use localsend::reqwest::{Client, RequestBuilder, Response};
use rusqlite::Connection;

struct Browser {
    client: Client,
    url: String,
    origin: String,
    cookie: String,
}

impl Browser {
    fn request(&self, method: Method, action: &str) -> RequestBuilder {
        self.client.request(method, format!("{}{action}", self.url))
            .header(header::ORIGIN, &self.origin).header(header::COOKIE, &self.cookie)
    }

    async fn pair(room: &Room) -> Self {
        let client = Client::builder().no_proxy().timeout(Duration::from_secs(8)).build().unwrap();
        let mut browser = Self {
            client, url: format!("{}{}", room.origin, room.prefix), origin: room.origin.clone(), cookie: String::new(),
        };
        let result = browser.request(Method::POST, "pair").header("x-pair-code", &room.code).send().await.unwrap();
        assert_eq!(result.status(), Status::NO_CONTENT);
        browser.cookie = result.headers()[header::SET_COOKIE].to_str().unwrap().split(';').next().unwrap().to_owned();
        browser
    }

    async fn get(&self, action: &str) -> Response {
        self.request(Method::GET, action).send().await.unwrap()
    }

    async fn decide(&self, id: &str, choice: &str) {
        let response = self.request(Method::POST, "decision")
            .header("x-file-id", id).header("x-decision", choice).send().await.unwrap();
        assert_eq!(response.status(), Status::NO_CONTENT);
    }

    fn offer(&self, name: &str, size: usize) -> JoinHandle<Response> {
        let request = self.request(Method::POST, "offer").json(&json!([{ "name": name, "size": size }]));
        tokio::spawn(async move { request.send().await.unwrap() })
    }

    async fn upload(&self, token: &str, name: &str, data: &'static [u8]) -> Response {
        self.request(Method::POST, "upload")
            .header("x-upload-token", token)
            .header("x-file-name", percent_encoding::utf8_percent_encode(name, percent_encoding::NON_ALPHANUMERIC).to_string())
            .header("x-file-size", data.len())
            .body(data).send().await.unwrap()
    }
}

async fn start(multiple: bool) -> (TempDirectory, Running) {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let temp = TempDirectory::new(&std::env::temp_dir(), Uuid::new_v4()).unwrap();
    let receiver = Receiver::new(temp.0.join("inbox"), json!({}), &temp.0.join("test.db")).unwrap();
    let running = Room::listen(Ipv4Addr::LOCALHOST, true, multiple, receiver, &temp.0).await.unwrap();
    (temp, running)
}

async fn offer_id(room: &Room) -> Uuid {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(offer) = room.offers().first() {
                return Uuid::parse_str(offer["id"].as_str().unwrap()).unwrap();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap()
}

async fn token(offer: JoinHandle<Response>) -> String {
    let response = offer.await.unwrap();
    assert_eq!(response.status(), Status::OK);
    response.json::<Vec<String>>().await.unwrap().pop().unwrap()
}

#[tokio::test]
async fn serves_legacy_assets_and_transfers_bidirectionally_with_explicit_approval() {
    let (temp, running) = start(false).await;
    let room = &running.room;
    let client = Client::builder().no_proxy().build().unwrap();
    let url = format!("{}{}", room.origin, room.prefix);
    assert_eq!(client.get(&url).send().await.unwrap().bytes().await.unwrap(), INDEX);
    assert_eq!(client.get(format!("{url}page.js")).send().await.unwrap().bytes().await.unwrap(), PAGE);
    assert_eq!(client.get(format!("{url}room")).send().await.unwrap().status(), Status::UNAUTHORIZED);
    let cross_origin = client.post(format!("{url}pair")).header(header::ORIGIN, "http://localhost")
        .header("x-pair-code", &room.code).send().await.unwrap();
    assert_eq!(cross_origin.status(), Status::FORBIDDEN);
    let browser = Browser::pair(room).await;

    let source = temp.0.join("待发送.txt");
    fs::write(&source, b"download").unwrap();
    let files = room.add(vec![source.clone()]).await.unwrap();
    let id = files[0]["id"].as_str().unwrap();
    assert_eq!(browser.get(id).await.status(), Status::FORBIDDEN);
    browser.decide(id, "accept").await;
    let response = browser.get(id).await;
    assert_eq!(response.status(), Status::OK);
    assert_eq!(response.headers()[header::CONTENT_LENGTH], "8");
    assert_eq!(response.bytes().await.unwrap(), &b"download"[..]);
    assert_eq!(fs::read(&source).unwrap(), b"download");

    assert_eq!(browser.request(Method::POST, "message").body("你好").send().await.unwrap().status(), Status::NO_CONTENT);
    assert_eq!(room.snapshot()["messages"][0]["text"], "你好");
    assert!(room.message("桌面回复"));
    assert_eq!(browser.get("room").await.json::<Value>().await.unwrap()["messages"][1]["text"], "桌面回复");

    let offer = browser.offer("需要拒绝.txt", 1);
    assert!(room.decide(offer_id(room).await, false));
    assert_eq!(offer.await.unwrap().status(), Status::FORBIDDEN);

    let offer = browser.offer("收到.txt", 6);
    assert!(room.decide(offer_id(room).await, true));
    let upload_token = token(offer).await;
    assert_eq!(browser.upload(&upload_token, "收到.txt", b"upload").await.status(), Status::CREATED);
    assert_eq!(fs::read(temp.0.join("inbox").join("收到.txt")).unwrap(), b"upload");
    assert_ne!(browser.upload(&upload_token, "收到.txt", b"upload").await.status(), Status::CREATED);

    let database = Connection::open(temp.0.join("test.db")).unwrap();
    let count: i64 = database.query_row("SELECT count(*) FROM transfers", [], |row| row.get(0)).unwrap();
    assert_eq!(count, 2);
    running.stop().await;
}

#[tokio::test]
async fn retries_failed_history_writes_without_copying_the_received_file_again() {
    let (temp, running) = start(true).await;
    let room = &running.room;
    let sender = Browser::pair(room).await;
    let recipient = Browser::pair(room).await;
    let database = Connection::open(temp.0.join("test.db")).unwrap();
    database.execute_batch("CREATE TRIGGER reject_transfer BEFORE INSERT ON transfers BEGIN
        SELECT RAISE(FAIL, 'simulated database failure'); END;").unwrap();

    let offer = sender.offer("重试.txt", 5);
    let prompt = offer_id(room).await;
    let view = recipient.get("room").await.json::<Value>().await.unwrap();
    let id = Uuid::parse_str(view["files"][0]["id"].as_str().unwrap()).unwrap();
    assert!(room.decide(prompt, true));
    let upload_token = token(offer).await;
    assert_eq!(sender.upload(&upload_token, "重试.txt", b"retry").await.status(), Status::CREATED);
    tokio::time::timeout(Duration::from_secs(5), async {
        while room.snapshot()["sharedFiles"][0]["saveFailed"] != true {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap();
    assert_eq!(fs::read(temp.0.join("inbox").join("重试.txt")).unwrap(), b"retry");

    database.execute_batch("DROP TRIGGER reject_transfer;").unwrap();
    assert!(room.retry_save(id).await);
    assert_eq!(room.snapshot()["sharedFiles"][0]["saved"], true);
    assert_eq!(fs::read_dir(temp.0.join("inbox")).unwrap().count(), 1);
    let count: i64 = database.query_row("SELECT count(*) FROM transfers", [], |row| row.get(0)).unwrap();
    assert_eq!(count, 1);
    running.stop().await;
}

#[tokio::test]
async fn relays_a_file_only_to_enrolled_members_who_accept() {
    let (temp, running) = start(true).await;
    let room = &running.room;
    let sender = Browser::pair(room).await;
    let recipient = Browser::pair(room).await;
    let offer = sender.offer("中转.bin", 5);
    let id = offer_id(room).await;
    let view = recipient.get("room").await.json::<Value>().await.unwrap();
    let file = view["files"][0]["id"].as_str().unwrap();
    let new_member = Browser::pair(room).await;
    assert_eq!(new_member.get(file).await.status(), Status::FORBIDDEN);
    assert_eq!(recipient.get(file).await.status(), Status::FORBIDDEN);

    recipient.decide(file, "accept").await;
    assert!(room.decide(id, false));
    let upload_token = token(offer).await;
    assert_eq!(sender.upload(&upload_token, "中转.bin", b"relay").await.status(), Status::CREATED);
    assert_eq!(recipient.get(file).await.bytes().await.unwrap(), &b"relay"[..]);
    assert_eq!(new_member.get(file).await.status(), Status::FORBIDDEN);
    assert!(!temp.0.join("inbox").join("中转.bin").exists());
    let staging = room.staging.0.clone();
    running.stop().await;
    assert!(!staging.exists());
}
