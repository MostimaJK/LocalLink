use locallink_transfer_core::Stream;
use std::net::{TcpListener, TcpStream};
use std::time::Duration;
#[test]
fn tcp_round_trip() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let size = 8 * 1024 * 1024 + 13;
    let timeout = Some(Duration::from_secs(10));
    let tx = std::thread::spawn(move || {
        let sock = TcpStream::connect(addr).unwrap();
        sock.set_write_timeout(timeout).unwrap();
        Stream::new(size)
            .send(
                std::io::Read::take(std::io::repeat(42), size),
                sock,
                256 * 1024,
            )
            .unwrap();
    });
    let (sock, _) = listener.accept().unwrap();
    sock.set_read_timeout(timeout).unwrap();
    let mut out = vec![];
    Stream::new(size).receive(sock, &mut out).unwrap();
    tx.join().unwrap();
    assert_eq!(out.len() as u64, size);
    assert!(out.iter().all(|&b| b == 42));
}

#[test]
fn disk_round_trip() {
    use locallink_transfer_core::{file_digest, receive_file, send_file};
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("源.bin");
    let dest = dir.path().join("收到.bin");
    let len = 8 * 1024 * 1024 + 37;
    fs::write(&source, vec![97; len]).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let tx = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (rx, _) = listener.accept().unwrap();
    tx.set_write_timeout(Some(Duration::from_secs(10))).unwrap();
    rx.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    std::thread::scope(|s| {
        let sender = s.spawn(|| send_file(&source, len as u64, tx));
        receive_file(rx, len as u64, &dest).unwrap();
        sender.join().unwrap().unwrap();
    });
    assert_eq!(
        file_digest(&source, || false).unwrap(),
        file_digest(&dest, || false).unwrap()
    );
}

#[test]
fn failed_receive_never_publishes_or_clobbers() {
    use locallink_transfer_core::{receive_file, send_file};
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source");
    let dest = dir.path().join("dest");
    fs::write(&source, b"abc").unwrap();
    let mut wire = Vec::new();
    assert!(send_file(&source, 2, &mut wire).is_err());
    send_file(&source, 3, &mut wire).unwrap();
    assert!(receive_file(&wire[..15], 3, &dest).is_err());
    let mut bad = wire.clone();
    bad[12] ^= 1;
    assert!(receive_file(&bad[..], 3, &dest).is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    fs::write(&dest, b"keep").unwrap();
    assert!(receive_file(&wire[..], 3, &dest).is_err());
    assert_eq!(fs::read(&dest).unwrap(), b"keep");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}
