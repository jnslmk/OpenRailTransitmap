"""Who is behind DB's operator codes.

DB publishes no list. These come from matching each code's lines and stations to the
operators of the same lines in data/lines.json, and only the larger ones are named.
"""

NAMES = {
    "X2": "erixx", "R1": "metronom", "R0": "enno", "X1": "erixx Holstein", "TDHS": "S-Bahn Hannover (Transdev)", "W3": "WestfalenBahn",
    "N1": "NordWestBahn", "RSNM": "Start Niedersachsen Mitte", "E0": "EVB", "O0": "nordbahn", "N4": "cantus",
    "R2RB": "eurobahn (RB)", "R2RE": "eurobahn (RE)", "NXRE": "National Express (RE)", "NXRB": "National Express (RB)", "R4NRN": "VIAS (Rhein-Ruhr)",
    "TR": "trans regio", "TDRR": "Transdev Rhein-Ruhr", "M2": "Regiobahn", "K4RB": "HLB (RB)", "V6RB": "vlexx (RB)", "V6RE": "vlexx (RE)", "R4": "VIAS (Rheingau, Odenwald)",
    "GAMEX": "Arverio Baden-Württemberg (MEX)", "GARE": "Arverio Baden-Württemberg (RE)", "GYRE": "Arverio Bayern (RE)", "GYRB": "Arverio Bayern (RB)",
    "SBSMEX": "DB Regio Stuttgart (MEX)", "S6": "SWEG", "A6": "AVG", "A9": "agilis", "Y8": "BRB (Oberland, Chiemgau)", "T8": "BRB (RB55-57)", "M8": "BRB (RE5, RB54, RB58)",
    "OWRE": "ODEG (RE)", "OWRB": "ODEG (RB)", "CXRB": "Mitteldeutsche Regiobahn", "RSMD": "Start Mitteldeutschland", "AMRB": "Abellio Mitteldeutschland (RB)",
    "EB": "Erfurter Bahn", "SB": "Süd-Thüringen-Bahn", "RD": "vogtlandbahn",
    "08": "S-Bahn Berlin", "0S": "S-Bahn Hamburg", "800725": "S-Bahn München", "800528": "S-Bahn Rhein-Main", "800643": "S-Bahn Stuttgart",
    "800486": "S-Bahn Mitteldeutschland (DB)", "800721": "S-Bahn Nürnberg", "801518": "DB Regio Mitte (S5 to S10)", "801539": "S-Bahn Rhein-Neckar",
    "8003S": "DB Regio NRW (S6, S11, S12, S19)", "800337": "DB Regio NRW (S1, S4)", "8003L1": "S2, S3, S9 (Rhein-Ruhr)", "800469": "S-Bahn Dresden",
    "800349": "DB Regio NRW (RE2, RE42)", "800165": "DB Regio Nordost (RB)", "800158": "DB Regio Nordost (RE)", "800352": "DB Regio NRW (Köln)", "800489": "DB Regio Südost (Magdeburg)",
}
