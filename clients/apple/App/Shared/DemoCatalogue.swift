#if DEBUG
import Foundation

/// The demo's films and shows: real titles with their real posters, backdrops
/// and cast photos, loaded live from TMDB's and TheTVDB's image servers (the
/// addresses Radarr's and Sonarr's public metadata services give). Runtimes,
/// ratings and genres are theirs; the summaries are our own words.
struct DemoTitle: Sendable {
    struct Person: Sendable {
        let id: String
        let name: String
        let role: String
        let photo: String?
    }

    let kind: String
    let id: Int
    let title: String
    let year: Int
    let runtime: Int
    let certificate: String?
    let rating: Double
    let genres: [String]
    let poster: String
    let backdrop: String
    let cast: [Person]
    let crew: [Person]
    var network: String? = nil

    var key: String { "\(kind)-\(id)" }
    var overview: String { Self.overviews[id] ?? "" }
    var people: [Person] { cast + crew }

    static func named(_ title: String) -> DemoTitle? { all.first { $0.title == title } }

    /// The Bear's episodes in the demo, with their stills.
    static let episodes: [(id: String, season: Int, number: Int, title: String, runtime: Int, still: String, overview: String)] = [
        ("e101", 1, 1, "System", 28, "https://artworks.thetvdb.com/banners/v4/episode/8442804/screencap/62c9682568252.jpg", "Carmy comes home to Chicago to run The Beef, his late brother's sandwich shop."),
        ("e102", 1, 2, "Hands", 31, "https://artworks.thetvdb.com/banners/v4/episode/9163448/screencap/62c968378d14a.jpg", "The kitchen strains under Carmy's new rules."),
        ("e103", 1, 3, "Brigade", 29, "https://artworks.thetvdb.com/banners/v4/episode/9163449/screencap/62b522f89c1dc.jpg", "Carmy tries a French brigade system on a doubtful staff."),
        ("e201", 2, 1, "Beef", 29, "https://artworks.thetvdb.com/banners/v4/episode/9762470/screencap/6493a82324a5b.jpg", "The team starts turning The Beef into a new restaurant."),
        ("e202", 2, 2, "Pasta", 30, "https://artworks.thetvdb.com/banners/v4/episode/9762471/screencap/6493a8577a596.jpg", "Money and time run short as the new place takes shape."),
        ("e203", 2, 3, "Sundae", 26, "https://artworks.thetvdb.com/banners/v4/episode/9762472/screencap/6493a87aa9b55.jpg", "Sydney goes looking for ideas for the new menu."),
    ]

    static let all: [DemoTitle] = [
        .init(kind: "movie", id: 329865, title: "Arrival", year: 2016, runtime: 116, certificate: "PG-13",
              rating: 7.6, genres: ["Drama", "Science Fiction", "Mystery"],
              poster: "https://image.tmdb.org/t/p/w500/pEzNVQfdzYDzVK0XqxERIw2x2se.jpg",
              backdrop: "https://image.tmdb.org/t/p/w1280/8MUZz7oPXQftFTslZpRP3CVMOoq.jpg",
              cast: [.init(id: "p9273", name: "Amy Adams", role: "Louise Banks", photo: "https://image.tmdb.org/t/p/w185/gn0K6c6d1L6qQrRc86iL8uyIqiF.jpg"),
                     .init(id: "p17604", name: "Jeremy Renner", role: "Ian Donnelly", photo: "https://image.tmdb.org/t/p/w185/yB84D1neTYXfWBaV0QOE9RF2VCu.jpg"),
                     .init(id: "p2178", name: "Forest Whitaker", role: "Colonel Weber", photo: "https://image.tmdb.org/t/p/w185/4w7l5JUwnwFNBy7J93ZwYN1nihm.jpg"),
                     .init(id: "p72873", name: "Michael Stuhlbarg", role: "Agent Halpern", photo: "https://image.tmdb.org/t/p/w185/aYB3SQm3h6ZyAdlbGyiNfakjx56.jpg")],
              crew: [.init(id: "p137427", name: "Denis Villeneuve", role: "Director", photo: "https://image.tmdb.org/t/p/w185/433lXlkdMGXzrpwnKM4Ul1sln15.jpg")]),
        .init(kind: "movie", id: 693134, title: "Dune: Part Two", year: 2024, runtime: 167, certificate: "PG-13",
              rating: 8.1, genres: ["Science Fiction", "Adventure"],
              poster: "https://image.tmdb.org/t/p/w500/6izwz7rsy95ARzTR3poZ8H6c5pp.jpg",
              backdrop: "https://image.tmdb.org/t/p/w1280/eZ239CUp1d6OryZEBPnO2n87gMG.jpg",
              cast: [.init(id: "p1190668", name: "Timothée Chalamet", role: "Paul Atreides", photo: "https://image.tmdb.org/t/p/w185/dFxpwRpmzpVfP1zjluH68DeQhyj.jpg"),
                     .init(id: "p505710", name: "Zendaya", role: "Chani", photo: "https://image.tmdb.org/t/p/w185/cc5gOrkI2vO1sAWynTjCJ1S9qIn.jpg"),
                     .init(id: "p933238", name: "Rebecca Ferguson", role: "Jessica", photo: "https://image.tmdb.org/t/p/w185/lJloTOheuQSirSLXNA3JHsrMNfH.jpg"),
                     .init(id: "p3810", name: "Javier Bardem", role: "Stilgar", photo: "https://image.tmdb.org/t/p/w185/zfRID0jx8DKBluPGU9xtk9sZWUt.jpg")],
              crew: [.init(id: "p137427", name: "Denis Villeneuve", role: "Director", photo: "https://image.tmdb.org/t/p/w185/433lXlkdMGXzrpwnKM4Ul1sln15.jpg")]),
        .init(kind: "movie", id: 438631, title: "Dune", year: 2021, runtime: 155, certificate: "PG-13",
              rating: 7.8, genres: ["Science Fiction", "Adventure"],
              poster: "https://image.tmdb.org/t/p/w500/v1tRXZ4JtD2Iv6fjkPvT4GiwslV.jpg",
              backdrop: "https://image.tmdb.org/t/p/w1280/xS0g3s4blsiPmtpjjb7chFjI1ip.jpg",
              cast: [.init(id: "p1190668", name: "Timothée Chalamet", role: "Paul Atreides", photo: "https://image.tmdb.org/t/p/w185/dFxpwRpmzpVfP1zjluH68DeQhyj.jpg"),
                     .init(id: "p933238", name: "Rebecca Ferguson", role: "Lady Jessica Atreides", photo: "https://image.tmdb.org/t/p/w185/lJloTOheuQSirSLXNA3JHsrMNfH.jpg"),
                     .init(id: "p25072", name: "Oscar Isaac", role: "Duke Leto Atreides", photo: "https://image.tmdb.org/t/p/w185/dW5U5yrIIPmMjRThR9KT2xH6nTz.jpg"),
                     .init(id: "p117642", name: "Jason Momoa", role: "Duncan Idaho", photo: "https://image.tmdb.org/t/p/w185/rsdpJXHtKDq4oAlWQyF01N4neBV.jpg")],
              crew: [.init(id: "p137427", name: "Denis Villeneuve", role: "Director", photo: "https://image.tmdb.org/t/p/w185/433lXlkdMGXzrpwnKM4Ul1sln15.jpg")]),
        .init(kind: "movie", id: 666277, title: "Past Lives", year: 2023, runtime: 106, certificate: "PG-13",
              rating: 7.7, genres: ["Drama", "Romance"],
              poster: "https://image.tmdb.org/t/p/w500/k3waqVXSnvCZWfJYNtdamTgTtTA.jpg",
              backdrop: "https://image.tmdb.org/t/p/w1280/7HR38hMBl23lf38MAN63y4pKsHz.jpg",
              cast: [.init(id: "p1260481", name: "Greta Lee", role: "Nora", photo: "https://image.tmdb.org/t/p/w185/6SydTis4XUcovlwIGskT59JowLX.jpg"),
                     .init(id: "p1387126", name: "Teo Yoo", role: "Hae Sung", photo: "https://image.tmdb.org/t/p/w185/vuzKCKo2kIskjbDEcl2EMLv6uhO.jpg"),
                     .init(id: "p37154", name: "John Magaro", role: "Arthur", photo: "https://image.tmdb.org/t/p/w185/ah4Jm4Lmrgab9xdHwRId80S4REd.jpg"),
                     .init(id: "p2309873", name: "Moon Seung-ah", role: "Young Nora", photo: "https://image.tmdb.org/t/p/w185/pMWmxsuKpOH7npeZNYCxJmZt993.jpg")],
              crew: [.init(id: "p2518227", name: "Celine Song", role: "Director", photo: "https://image.tmdb.org/t/p/w185/y3LRIOp63f96fCSf2eTANgY8bQU.jpg")]),
        .init(kind: "movie", id: 120467, title: "The Grand Budapest Hotel", year: 2014, runtime: 100, certificate: "R",
              rating: 8.0, genres: ["Comedy", "Drama"],
              poster: "https://image.tmdb.org/t/p/w500/eWdyYQreja6JGCzqHWXpWHDrrPo.jpg",
              backdrop: "https://image.tmdb.org/t/p/w1280/xHDynIimfsgj0ZOs0j5ma8v1vmM.jpg",
              cast: [.init(id: "p5469", name: "Ralph Fiennes", role: "M. Gustave", photo: "https://image.tmdb.org/t/p/w185/tJr9GcmGNHhLVVEH3i7QYbj6hBi.jpg"),
                     .init(id: "p1164", name: "F. Murray Abraham", role: "Mr. Moustafa", photo: "https://image.tmdb.org/t/p/w185/p2RYVGdrcP0m70BkkiKcwyrDeim.jpg"),
                     .init(id: "p1291350", name: "Tony Revolori", role: "Zero", photo: "https://image.tmdb.org/t/p/w185/tSF6XmXDikrKZbFUeoDnafXxKjT.jpg"),
                     .init(id: "p3490", name: "Adrien Brody", role: "Dmitri", photo: "https://image.tmdb.org/t/p/w185/1dBItgLFBNGEXnI48VvnnN2vFaX.jpg")],
              crew: [.init(id: "p5655", name: "Wes Anderson", role: "Director", photo: "https://image.tmdb.org/t/p/w185/s03CeUeC5yAXyB1acqP0zGNo2SC.jpg")]),
        .init(kind: "movie", id: 346648, title: "Paddington 2", year: 2017, runtime: 104, certificate: "PG",
              rating: 7.5, genres: ["Adventure", "Comedy", "Family"],
              poster: "https://image.tmdb.org/t/p/w500/1OJ9vkD5xPt3skC6KguyXAgagRZ.jpg",
              backdrop: "https://image.tmdb.org/t/p/w1280/iJgNOTSBNrC90U2xyYq9ln0b35o.jpg",
              cast: [.init(id: "p17064", name: "Ben Whishaw", role: "Paddington Brown (voice)", photo: "https://image.tmdb.org/t/p/w185/e74Cz65ifeNb9zHfUTvF5rTix0d.jpg"),
                     .init(id: "p39658", name: "Sally Hawkins", role: "Mary Brown", photo: "https://image.tmdb.org/t/p/w185/1dtDq82dM2YQ17lBL4ZKPJo5LKw.jpg"),
                     .init(id: "p19923", name: "Hugh Bonneville", role: "Henry Brown", photo: "https://image.tmdb.org/t/p/w185/skbxj8MUuNiI39ZkP38uEirU0bC.jpg"),
                     .init(id: "p1304661", name: "Madeleine Harris", role: "Judy Brown", photo: "https://image.tmdb.org/t/p/w185/tvwnWhlM2M8RTOnnHc2wU7aE3yw.jpg")],
              crew: [.init(id: "p101666", name: "Paul King", role: "Director", photo: "https://image.tmdb.org/t/p/w185/hDixADZQOBP0E3G9ZxC4kuNHO0.jpg")]),
        .init(kind: "movie", id: 129, title: "Spirited Away", year: 2001, runtime: 125, certificate: "PG",
              rating: 8.5, genres: ["Animation", "Family", "Fantasy"],
              poster: "https://image.tmdb.org/t/p/w500/jUo8cNmU400WtZiJss45HNXlQ2e.jpg",
              backdrop: "https://image.tmdb.org/t/p/w1280/mSDsSDwaP3E7dEfUPWy4J0djt4O.jpg",
              cast: [.init(id: "p19587", name: "Rumi Hiiragi", role: "Chihiro (voice)", photo: "https://image.tmdb.org/t/p/w185/nTKM4GgfkrZvAOFL55uhEuckt7M.jpg"),
                     .init(id: "p19588", name: "Miyu Irino", role: "Haku (voice)", photo: "https://image.tmdb.org/t/p/w185/8qEEhHUObNvGQr4e6eqLu5z4qTz.jpg"),
                     .init(id: "p19589", name: "Mari Natsuki", role: "Yubaba / Zeniba (voice)", photo: "https://image.tmdb.org/t/p/w185/MIFzUc77Sx57FQOZsoiGWEbpH2.jpg"),
                     .init(id: "p19590", name: "Takashi Naito", role: "Father (voice)", photo: "https://image.tmdb.org/t/p/w185/xwsm0ygjG79jLIogutwo6r64igy.jpg")],
              crew: [.init(id: "p608", name: "Hayao Miyazaki", role: "Director", photo: "https://image.tmdb.org/t/p/w185/ouhjt9KugzhWtdEyBPipihB3ic8.jpg")]),
        .init(kind: "movie", id: 976893, title: "Perfect Days", year: 2023, runtime: 124, certificate: "PG",
              rating: 7.8, genres: ["Drama"],
              poster: "https://image.tmdb.org/t/p/w500/tvUHVSTJV9ITON3oyHaWp7oaAc8.jpg",
              backdrop: "https://image.tmdb.org/t/p/w1280/7WBIaphEm09Z8WFBo85kWGxYYkk.jpg",
              cast: [.init(id: "p18056", name: "Koji Yakusho", role: "Hirayama", photo: "https://image.tmdb.org/t/p/w185/r2WyVRyl6EJgyPKUJCB7D9cKYPE.jpg"),
                     .init(id: "p1015822", name: "Tokio Emoto", role: "Takashi", photo: "https://image.tmdb.org/t/p/w185/3rJvkwGgA4IQWh5kxKEWjungq8m.jpg"),
                     .init(id: "p4011271", name: "Arisa Nakano", role: "Niko", photo: "https://image.tmdb.org/t/p/w185/q5mHmgPUGF3HBWsccog3z3B9y6p.jpg"),
                     .init(id: "p3086230", name: "Aoi Yamada", role: "Aya", photo: "https://image.tmdb.org/t/p/w185/4VJzAyq9gZxUxdzk0u8bNwGkhDS.jpg")],
              crew: [.init(id: "p2303", name: "Wim Wenders", role: "Director", photo: "https://image.tmdb.org/t/p/w185/7Y4mkVstQxhegwlOwAsGRfZfHXC.jpg")]),
        .init(kind: "series", id: 403294, title: "The Bear", year: 2022, runtime: 35, certificate: "TV-MA",
              rating: 8.5, genres: ["Comedy", "Drama", "Food"],
              poster: "https://artworks.thetvdb.com/banners/v4/series/403294/posters/69fdd1b91925f.jpg",
              backdrop: "https://artworks.thetvdb.com/banners/v4/series/403294/backgrounds/646fadd1ec73d.jpg",
              cast: [.init(id: "t342048", name: "Jeremy Allen White", role: "Carmen 'Carmy' Berzatto", photo: "https://artworks.thetvdb.com/banners/v4/actor/342048/photo/64f25057bf823.jpg"),
                     .init(id: "t8157168", name: "Ayo Edebiri", role: "Sydney", photo: "https://artworks.thetvdb.com/banners/v4/actor/8157168/photo/6359deb5bf579.jpg"),
                     .init(id: "t315725", name: "Ebon Moss-Bachrach", role: "Richie", photo: "https://artworks.thetvdb.com/banners/v4/actor/315725/photo/685d68b13f875.jpg"),
                     .init(id: "tAbbyElliott", name: "Abby Elliott", role: "Sugar", photo: nil)],
              crew: [], network: "Hulu"),
        .init(kind: "series", id: 371980, title: "Severance", year: 2022, runtime: 49, certificate: "TV-MA",
              rating: 8.6, genres: ["Drama", "Mystery", "Science Fiction"],
              poster: "https://artworks.thetvdb.com/banners/v4/series/371980/posters/621096b26f0e2.jpg",
              backdrop: "https://artworks.thetvdb.com/banners/v4/series/371980/backgrounds/61bdee7c62d99.jpg",
              cast: [.init(id: "tAdamScott", name: "Adam Scott", role: "Mark Scout", photo: "https://artworks.thetvdb.com/banners/person/274370/primary.jpg"),
                     .init(id: "t296815", name: "Britt Lower", role: "Helly", photo: "https://artworks.thetvdb.com/banners/v4/actor/296815/photo/67ba01b5cc513.jpg"),
                     .init(id: "t311092", name: "Patricia Arquette", role: "Harmony Cobel / Mrs. Selvig", photo: "https://artworks.thetvdb.com/banners/v4/actor/311092/photo/61be0c22624ae.jpg"),
                     .init(id: "t296928", name: "Zach Cherry", role: "Dylan", photo: "https://artworks.thetvdb.com/banners/v4/actor/296928/photo/62656c277637b.jpg")],
              crew: [], network: "Apple TV"),
        .init(kind: "series", id: 372264, title: "Slow Horses", year: 2022, runtime: 46, certificate: "TV-MA",
              rating: 8.4, genres: ["Suspense", "Thriller"],
              poster: "https://artworks.thetvdb.com/banners/v4/series/372264/posters/637d209da8190.jpg",
              backdrop: "https://artworks.thetvdb.com/banners/v4/series/372264/backgrounds/63896cb293707.jpg",
              cast: [.init(id: "tGaryOldman", name: "Gary Oldman", role: "Jackson Lamb", photo: "https://artworks.thetvdb.com/banners/person/327268/primary.jpg"),
                     .init(id: "t290936", name: "Jack Lowden", role: "River Cartwright", photo: "https://artworks.thetvdb.com/banners/v4/actor/290936/photo/67f85a9def567.jpg"),
                     .init(id: "tKristinScottThomas", name: "Kristin Scott Thomas", role: "Diana Taverner", photo: "https://artworks.thetvdb.com/banners/person/261537/primary.jpg"),
                     .init(id: "t303288", name: "Aimee-Ffion Edwards", role: "Shirley Dander", photo: "https://artworks.thetvdb.com/banners/v4/actor/303288/photo/65fd8cb4e9fe0.jpg")],
              crew: [], network: "Apple TV"),
    ]

    private static let overviews: [Int: String] = [
        329_865: "When twelve strange ships touch down around the world, a linguist races to understand their language before fear turns to war.",
        693_134: "Paul Atreides joins the Fremen in the desert and must choose between the woman he loves and the fate of the universe.",
        438_631: "A gifted young heir is sent to the most dangerous planet in the universe, where his family's future rests on its spice.",
        666_277: "Two childhood friends from Seoul meet again in New York twenty years later and wonder what might have been.",
        120_467: "The legendary concierge of a grand European hotel and his loyal lobby boy are swept up in the theft of a priceless painting.",
        346_648: "Paddington takes odd jobs to buy Aunt Lucy the perfect birthday present, until it is stolen and he is blamed.",
        129: "Ten-year-old Chihiro wanders into a world of spirits and must work in a bathhouse to free herself and her parents.",
        976_893: "A Tokyo toilet cleaner finds quiet joy in his routines: music on cassette, paperbacks, and light through the trees.",
        403_294: "A young fine-dining chef comes home to Chicago to run his late brother's chaotic sandwich shop.",
        371_980: "Office workers have their memories split between work and home, until one of them starts asking questions.",
        372_264: "Disgraced MI5 agents, exiled to a dead-end office, keep stumbling into the spy work they were banished from.",
    ]
}
#endif
