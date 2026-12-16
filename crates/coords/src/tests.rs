use super::*;

fn close(a: &[f64], b: &[f64], eps: f64) {
    assert_eq!(a.len(), b.len());
    for (x, y) in a.iter().zip(b) {
        assert!((x - y).abs() <= eps, "{a:?} vs {b:?}");
    }
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// q v q*, the formula Unreal's FQuat::RotateVector also uses.
fn rotate(q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let u = [q[0], q[1], q[2]];
    let t = cross(u, v).map(|c| 2.0 * c);
    let ut = cross(u, t);
    [0, 1, 2].map(|i| v[i] + q[3] * t[i] + ut[i])
}

fn quat_axis_angle(axis: [f64; 3], angle: f64) -> [f64; 4] {
    let s = (angle / 2.0).sin();
    [axis[0] * s, axis[1] * s, axis[2] * s, (angle / 2.0).cos()]
}

#[test]
fn axes_map_forward_left_up() {
    assert_eq!(direction_to_ue([0.0, 0.0, 1.0]), [1.0, 0.0, 0.0], "forward is +X");
    assert_eq!(direction_to_ue([1.0, 0.0, 0.0]), [0.0, -1.0, 0.0], "left is -Y (Y is right)");
    assert_eq!(direction_to_ue([0.0, 1.0, 0.0]), [0.0, 0.0, 1.0], "up is +Z");
    assert_eq!(position_to_ue([1.0, 2.0, 3.0]), [300.0, -100.0, 200.0]);
}

#[test]
fn everything_round_trips() {
    let v = [0.37, -12.5, 40000.25];
    close(&position_from_ue(position_to_ue(v)), &v, 1e-9);
    close(&direction_from_ue(direction_to_ue(v)), &v, 0.0);
    close(&velocity_from_ue(velocity_to_ue(v)), &v, 1e-9);
    close(&angular_velocity_from_ue(angular_velocity_to_ue(v)), &v, 0.0);
    close(&torque_from_ue(torque_to_ue(v)), &v, 1e-9);
    let q = quat_axis_angle([0.6, 0.0, 0.8], 1.1);
    close(&quat_from_ue(quat_to_ue(q)), &q, 0.0);
}

#[test]
fn rotations_and_pseudovectors_stay_consistent_across_the_flip() {
    let q = quat_axis_angle([0.267, 0.534, 0.802], 0.9);
    let v = [0.4, -1.3, 2.2];
    // Rotating then converting equals converting then rotating with the converted quat.
    close(&direction_to_ue(rotate(q, v)), &rotate(quat_to_ue(q), direction_to_ue(v)), 1e-12);
    // Velocity of a point on a spinning body: v = w x r, in either frame.
    let w = [0.5, -2.0, 3.0];
    let r = [1.2, 0.3, -0.7];
    close(&velocity_to_ue(cross(w, r)), &cross(angular_velocity_to_ue(w), position_to_ue(r)), 1e-9);
    // Torque from a force at a lever arm: t = r x F.
    let f = [10.0, -4.0, 2.5];
    close(&torque_to_ue(cross(r, f)), &cross(position_to_ue(r), velocity_to_ue(f)), 1e-9);
    // Yawing left in our frame (about +Y) yaws left in Unreal, i.e. negative about +Z.
    let yaw = quat_to_ue(quat_axis_angle([0.0, 1.0, 0.0], 0.5));
    assert!(yaw[2] < 0.0 && yaw[0] == 0.0 && yaw[1] == 0.0);
}

#[test]
fn shared_test_vectors_hold() {
    let doc: serde_json::Value = serde_json::from_str(include_str!("../vectors.json")).unwrap();
    let arr = |v: &serde_json::Value| v.as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect::<Vec<_>>();
    let vectors = doc["vectors"].as_array().unwrap();
    assert!(vectors.len() >= 8);
    for t in vectors {
        let ours = arr(&t["ours"]);
        let ue = arr(&t["ue"]);
        let three = || [ours[0], ours[1], ours[2]];
        let got: Vec<f64> = match t["kind"].as_str().unwrap() {
            "position" => position_to_ue(three()).to_vec(),
            "direction" => direction_to_ue(three()).to_vec(),
            "angular_velocity" => angular_velocity_to_ue(three()).to_vec(),
            "quaternion" => quat_to_ue([ours[0], ours[1], ours[2], ours[3]]).to_vec(),
            k => panic!("unknown kind {k}"),
        };
        close(&got, &ue, 1e-9);
    }
}
