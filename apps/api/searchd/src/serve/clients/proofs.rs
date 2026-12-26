//! What a client receives is what `send` was given, whole and in order, however little of it
//! each write takes. `send` and `flush` each keep that true from any state in which it is, so
//! it holds after any number of them. A broken client is sent nothing more.
//! Bounds: an outbox of up to 4 bytes with any part of it sent, and a part of up to 3 bytes.
//! `write_some` is a stand-in that takes any part of the bytes, then may fail.

use std::mem;
use std::os::fd::FromRawFd;

use super::*;

const HELD: usize = 4;
const PART: usize = 3;
const MOST: usize = HELD + PART;

/// The bytes the stream took, and how many.
static mut TOOK: ([u8; MOST], usize) = ([0; MOST], 0);

fn take_some(_: &UnixStream, bytes: &[u8]) -> io::Result<usize> {
    let taken: usize = kani::any();
    kani::assume(taken <= bytes.len());
    // SAFETY: a harness has one thread.
    let (took, at) = unsafe { &mut *(&raw mut TOOK) };
    took[*at..*at + taken].copy_from_slice(&bytes[..taken]);
    *at += taken;
    if kani::any() {
        Ok(taken)
    } else {
        Err(io::ErrorKind::BrokenPipe.into())
    }
}

fn no_clock() -> Instant {
    // SAFETY: an Instant of zeros is a valid time.
    unsafe { mem::zeroed() }
}

/// A client in any state `holds` allows, with `held` bytes in its outbox.
fn any_client(outbox: &[u8]) -> Client {
    let sent: usize = kani::any();
    let client = Client {
        // SAFETY: nothing reads, writes or closes the descriptor. The client is forgotten.
        stream: unsafe { UnixStream::from_raw_fd(3) },
        owner: true,
        inbox: Vec::new(),
        inbox_pos: 0,
        outbox: outbox.to_vec(),
        sent,
        waiting: 0,
        ended: false,
        broken: kani::any(),
        unfinished: false,
        interest: None,
        last_active: no_clock(),
    };
    kani::assume(sent <= outbox.len());
    kani::assume(client.unsent() > 0 || outbox.is_empty());
    client
}

/// What was still to go before the step, then what the step added, is what the stream took
/// in it and what is still to go now.
fn holds(client: &Client, left: &[u8], added: &[u8]) {
    // SAFETY: a harness has one thread.
    let (took, taken) = unsafe { &*(&raw const TOOK) };
    let want = |at: usize| {
        if at < left.len() {
            left[at]
        } else {
            added[at - left.len()]
        }
    };
    let at: usize = kani::any();
    kani::assume(at < left.len() + added.len());
    assert!(client.sent <= client.outbox.len());
    assert!(*taken <= left.len() + added.len());
    if at < *taken {
        assert!(took[at] == want(at));
    }
    if !client.broken {
        assert!(client.unsent() == left.len() + added.len() - *taken);
        if at >= *taken {
            assert!(client.outbox[client.sent + at - *taken] == want(at));
        }
        if client.unsent() == 0 {
            assert!(client.outbox.is_empty() && client.sent == 0);
        }
    }
}

fn sends<const HELD: usize>() {
    let (outbox, part): ([u8; HELD], [u8; PART]) = (kani::any(), kani::any());
    let mut client = any_client(&outbox);
    let (sent, was_broken) = (client.sent, client.broken);
    let len: usize = kani::any();
    kani::assume(len <= PART);
    client.send(&[&part[..len]]);
    if !was_broken {
        holds(&client, &outbox[sent..], &part[..len]);
    } else {
        // SAFETY: a harness has one thread.
        let taken = unsafe { (*(&raw const TOOK)).1 };
        assert!(taken == 0 && client.broken);
    }
    mem::forget(client);
}

#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(write_some, take_some)]
#[kani::stub(std::time::Instant::now, no_clock)]
fn sending_keeps_every_byte_in_order() {
    sends::<0>();
}

#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(write_some, take_some)]
#[kani::stub(std::time::Instant::now, no_clock)]
fn sending_after_unsent_bytes_keeps_every_byte_in_order() {
    sends::<HELD>();
}

#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(write_some, take_some)]
#[kani::stub(std::time::Instant::now, no_clock)]
fn flushing_keeps_every_byte_in_order() {
    let outbox: [u8; HELD] = kani::any();
    let mut client = any_client(&outbox);
    let sent = client.sent;
    client.flush();
    holds(&client, &outbox[sent..], &[]);
    kani::cover!(!client.broken && client.outbox.is_empty());
    kani::cover!(!client.broken && client.sent > 0);
    kani::cover!(!client.broken && client.outbox.len() < HELD && client.unsent() > 0);
    mem::forget(client);
}
